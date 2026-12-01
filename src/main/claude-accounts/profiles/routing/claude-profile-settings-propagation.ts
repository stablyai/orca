import { watch, type FSWatcher } from 'node:fs'
import { access, lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import {
  claudeProfileMarkerPath,
  describeClaudeProfile,
  resolveClaudeDefaultHome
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
  /** Counts finished account setups, so a pass that overlapped one does not record its stamp. */
  private setups = 0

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
    const report = await this.args.runSetup({ ...job, ...(await this.jobBase()) })
    if (job.kind === 'setup') {
      // A save between setup's copy and its marker was skipped by the last full sync.
      this.setups++
      this.syncedStamp = null
    }
    return report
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

  /** Folders setup finished; it syncs the rest itself. */
  private async preparedHomes(): Promise<string[]> {
    const homes = await Promise.all(
      this.args.getSettings().claudeManagedAccounts.map(async (account) => {
        try {
          const profile = describeClaudeProfile(this.args.dataRoot, account.id, {
            executionHostId: 'local',
            runtime: 'host'
          })
          const info = await lstat(profile.home)
          await access(claudeProfileMarkerPath(profile))
          return info.isDirectory() ? profile.home : null
        } catch {
          return null
        }
      })
    )
    return homes.filter((home) => home !== null)
  }

  private async syncOnce(): Promise<void> {
    const setups = this.setups
    const stamp = await this.baseStamp()
    const profileHomes = await this.preparedHomes()
    if (profileHomes.length > 0) {
      const report = await this.runJob({ kind: 'settings', profileHomes })
      if (report.warnings.length > 0) {
        console.warn('[claude-profile] Account settings sync was incomplete:', report)
        return
      }
    }
    if (setups === this.setups) {
      this.syncedStamp = stamp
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
  async current(): Promise<void> {
    await this.ready
    this.watchDefaultHome()
    await this.running?.catch(() => {})
    if ((await this.baseStamp()) !== this.syncedStamp) {
      await this.syncAll().catch((error: unknown) => {
        console.warn('[claude-profile] Account settings sync failed:', error)
      })
    }
  }

  // The folder, not the file: saves that replace settings.json would end a file watch.
  private watchDefaultHome(): void {
    if (this.watcher) {
      return
    }
    try {
      const watcher = watch(this.defaultHome(), { persistent: false }, (_event, name) => {
        if (name && name !== 'settings.json') {
          return
        }
        clearTimeout(this.settle)
        this.settle = setTimeout(() => this.syncAllInBackground(), SETTLE_MS)
        this.settle.unref?.()
      })
      watcher.on('error', () => {
        watcher.close()
        this.watcher = null
      })
      this.watcher = watcher
    } catch {
      // No folder yet; launches check again.
    }
  }

  /** Sync now, for edits made while Orca was closed, and on each later edit. */
  start(): void {
    void this.ready.then(() => {
      this.watchDefaultHome()
      this.syncAllInBackground()
    })
  }
}
