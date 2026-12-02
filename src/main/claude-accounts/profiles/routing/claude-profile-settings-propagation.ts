import { watch, type FSWatcher } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import {
  claudeProfileMarkerPath,
  describeClaudeProfile,
  resolveClaudeDefaultHome,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import type {
  ClaudeProfileJobBase,
  ClaudeProfileJobRequest,
  ClaudeProfileWorkerJob
} from '../setup/claude-profile-setup-job'
import type { ClaudeProfileRouter, ClaudeProfileRouterSettings } from './claude-profile-router'

// Editors save in bursts; one sync covers them.
const SETTLE_MS = 300

/** Carries System default settings.json edits to every set-up account folder on this host. */
export class ClaudeProfileSettingsPropagation {
  private watcher: FSWatcher | null = null
  private settle: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | null = null
  private again = false
  /** The System default settings.json every account folder last synced from. */
  private syncedStamp: string | null = null
  /** Counts first setups, so a pass that overlapped one does not record its stamp. */
  private setups = 0
  /** Accounts the last full sync could not update; their own launches sync again. */
  private failed: ReadonlySet<string> = new Set()
  /** One launch sync per account and settings.json version, shared by concurrent launches. */
  private launchSyncs = new Map<string, { stamp: string; run: Promise<void> }>()

  constructor(
    private readonly router: Pick<ClaudeProfileRouter, 'userHome' | 'userConfigDir'>,
    /** Resolves once the System default home is known. */
    private readonly ready: Promise<unknown>,
    private readonly args: {
      dataRoot: string
      getSettings: () => ClaudeProfileRouterSettings
      /** Injected so this module stays free of blocking helpers. */
      runSetup: (job: ClaudeProfileWorkerJob) => Promise<ClaudeProfileSetupReport>
      claudeCommand: () => string
    }
  ) {}

  /** Run an account job in the setup worker with the current homes and hook options. */
  async runJob(job: ClaudeProfileJobRequest): Promise<ClaudeProfileSetupReport> {
    await this.ready
    this.watchDefaultHome()
    // Full syncs skip folders setup has not finished, so only a first setup can miss a save.
    const first =
      job.kind === 'setup' &&
      (await access(claudeProfileMarkerPath(job.profile)).then(
        () => false,
        () => true
      ))
    const report = await this.args.runSetup({ ...job, ...(await this.jobBase()) })
    if (first) {
      this.setups++
      this.syncedStamp = null
    }
    return report
  }

  /** Resolves once no settings pass is writing, so an account folder can be removed. */
  async idle(): Promise<void> {
    await this.running?.catch(() => {})
  }

  private defaultHome(): string {
    return resolveClaudeDefaultHome(this.router.userHome, this.router.userConfigDir())
  }

  /** What every account job needs: whose homes, and whether to install Orca's hooks. */
  private async jobBase(): Promise<ClaudeProfileJobBase> {
    const hooks = isAgentStatusHooksEnabledForAgent(this.args.getSettings(), 'claude')
    const version = hooks ? await probeRecentClaudeCliVersion(this.args.claudeCommand()) : null
    return {
      userHome: this.router.userHome,
      userConfigDir: this.router.userConfigDir(),
      hooks,
      claudeVersion: version ?? undefined
    }
  }

  private async baseStamp(): Promise<string> {
    return stat(join(this.defaultHome(), 'settings.json')).then(
      (info) => `${info.ino}:${info.size}:${info.mtimeMs}`,
      () => 'absent'
    )
  }

  /** Accounts whose folder setup finished; it syncs the rest itself. */
  private async preparedProfiles(): Promise<ClaudeProfileDescriptor[]> {
    const profiles = await Promise.all(
      this.args.getSettings().claudeManagedAccounts.map(async (account) => {
        try {
          const profile = describeClaudeProfile(this.args.dataRoot, account.id, {
            executionHostId: 'local',
            runtime: 'host'
          })
          await access(claudeProfileMarkerPath(profile))
          return profile
        } catch {
          return null
        }
      })
    )
    return profiles.filter((profile) => profile !== null)
  }

  private async syncOnce(): Promise<void> {
    const setups = this.setups
    const stamp = await this.baseStamp()
    // A watch event that changed nothing, like a chmod, costs no pass; failed accounts retry on launch.
    if (stamp === this.syncedStamp) {
      return
    }
    const profiles = await this.preparedProfiles()
    let failed: ReadonlySet<string> = new Set()
    if (profiles.length > 0) {
      const report = await this.runJob({
        kind: 'settings',
        dataRoot: this.args.dataRoot,
        profiles
      })
      if (report.warnings.length > 0) {
        console.warn('[claude-profile] Account settings sync was incomplete:', report)
        // Warnings name `<account>/<surface>`; one broken folder must not cost every launch a pass.
        failed = new Set(report.warnings.map((warning) => warning.surface.split('/')[0]))
      }
    }
    if (setups === this.setups) {
      this.syncedStamp = stamp
      this.failed = failed
    }
  }

  /** Every set-up account, selected or not, so idle accounts and System default stay current. */
  syncAll(): Promise<void> {
    this.again = true
    this.running ??= (async () => {
      try {
        while (this.again) {
          this.again = false
          await this.syncOnce()
        }
      } finally {
        this.running = null
      }
    })()
    return this.running
  }

  private syncAllInBackground(): void {
    this.syncAll().catch((error: unknown) => {
      console.warn('[claude-profile] Account settings sync failed:', error)
    })
  }

  /** Before a launch: catches edits the watch missed, like a settings.json symlinked elsewhere. */
  async current(profile: ClaudeProfileDescriptor): Promise<void> {
    await this.ready
    this.watchDefaultHome()
    const stamp = await this.baseStamp()
    const stale = stamp !== this.syncedStamp
    const id = profile.accountId
    if (!stale && !this.failed.has(id)) {
      return
    }
    const prior = this.launchSyncs.get(id)
    if (prior?.stamp === stamp) {
      return prior.run
    }
    // Other accounts catch up in the background; the launch waits only for its own folder.
    if (stale) {
      this.syncAllInBackground()
    }
    const run = this.runJob({ kind: 'settings', dataRoot: this.args.dataRoot, profiles: [profile] })
      .then((report) => {
        if (report.warnings.length > 0) {
          throw new Error(report.warnings.map((warning) => warning.detail).join('; '))
        }
        this.failed = new Set([...this.failed].filter((failed) => failed !== id))
      })
      .catch((error: unknown) => {
        // Not shared, so the next launch tries again.
        this.launchSyncs.delete(id)
        console.warn('[claude-profile] Account settings sync failed:', error)
      })
    this.launchSyncs.set(id, { stamp, run })
    return run
  }

  // The folder, not the file: saves that replace settings.json would end a file watch.
  private watchDefaultHome(): void {
    if (this.watcher) {
      return
    }
    const home = this.defaultHome()
    try {
      this.watcher = this.watchFolder(home, (name) => name === 'settings.json')
    } catch {
      // No folder yet: watch its parent until it appears; launches check again regardless.
      try {
        this.watcher = this.watchFolder(
          dirname(home),
          (name) => name === basename(home),
          () => {
            this.watcher?.close()
            this.watcher = null
            this.watchDefaultHome()
          }
        )
      } catch {
        // Neither exists; the next account job or launch tries again.
      }
    }
  }

  private watchFolder(
    folder: string,
    matches: (name: string) => boolean,
    onMatch?: () => void
  ): FSWatcher {
    const watcher = watch(folder, { persistent: false }, (_event, name) => {
      if (name && !matches(name)) {
        return
      }
      onMatch?.()
      clearTimeout(this.settle)
      this.settle = setTimeout(() => this.syncAllInBackground(), SETTLE_MS)
      this.settle.unref?.()
    })
    watcher.on('error', () => {
      watcher.close()
      if (this.watcher === watcher) {
        this.watcher = null
      }
    })
    return watcher
  }

  /** Sync now, for edits made while Orca was closed, and on each later edit. */
  start(): void {
    void this.ready.then(() => {
      this.watchDefaultHome()
      this.syncAllInBackground()
    })
  }
}
