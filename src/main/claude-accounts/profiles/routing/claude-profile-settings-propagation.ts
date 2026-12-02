import { watch, type FSWatcher } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import {
  claudeProfileMarkerPath,
  describeClaudeProfile,
  resolveClaudeDefaultHome,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import type { ClaudeProfileReport } from '../claude-profile-report'
import { claudeSettingsSourceDigest } from '../setup/claude-profile-settings-merge'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import type {
  ClaudeProfileJobBase,
  ClaudeProfileJobRequest,
  ClaudeProfileWorkerJob
} from '../setup/claude-profile-setup-job'
import { serializeClaudeAccountSettingsWrites } from './claude-account-settings-writes'
import type { ClaudeProfileRouter, ClaudeProfileRouterSettings } from './claude-profile-router'

// Editors save in bursts; one sync covers them.
const SETTLE_MS = 300

type Waiter = { done: Promise<void>; settle: () => void }

function createWaiter(): Waiter {
  const { promise, resolve } = Promise.withResolvers<void>()
  return { done: promise, settle: resolve }
}

/** What an account folder holds: the ~/.claude settings it synced from, and Orca's hook setup. */
function freshnessKey(source: string, base: ClaudeProfileJobBase): string {
  return JSON.stringify([source, base.hooks, base.hooks ? (base.claudeVersion ?? null) : null])
}

/** Accounts a job could not bring fully up to date; warnings name `<account>/<surface>`. */
function incompleteAccounts(report: ClaudeProfileReport): Set<string> {
  return new Set(report.warnings.map((warning) => warning.surface.split('/')[0]))
}

/**
 * Carries System default settings.json edits to every set-up account folder on this host.
 * Launches and full passes share one queue: an account waiting or running is never queued twice,
 * accounts asked for while a job runs ride the next job together, and each account counts as
 * current only for the exact settings content and hook setup its last successful sync wrote.
 */
export class ClaudeProfileSettingsPropagation {
  private watcher: FSWatcher | null = null
  private settle: ReturnType<typeof setTimeout> | undefined
  /** By account: the freshness key its folder was last synced to without a warning. */
  private readonly fresh = new Map<string, string>()
  private readonly queued = new Map<string, ClaudeProfileDescriptor>()
  private readonly waiters = new Map<string, Waiter>()
  /** Removed while a job could still report on them; that report must not bring them back. */
  private readonly removed = new Set<string>()
  private draining: Promise<void> | null = null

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

  /** Account setup in the worker, then this account's settings and hooks through the queue. */
  async setUp(profile: ClaudeProfileDescriptor): Promise<ClaudeProfileSetupReport> {
    await this.ready
    this.watchDefaultHome()
    const job = { kind: 'setup' as const, dataRoot: this.args.dataRoot, profile }
    // Not in turn with settings writers: setup leaves settings.json to the settings job.
    const report = await this.args.runSetup({ ...job, ...(await this.jobBase()) })
    if (report.outcome === 'prepared') {
      await this.current(profile)
    }
    return report
  }

  /** Drops an account's state, then waits out any job still writing; it cannot mark it current. */
  forget(accountId: string): Promise<void> {
    this.removed.add(accountId)
    this.fresh.delete(accountId)
    this.queued.delete(accountId)
    this.finish(accountId)
    return this.idle()
  }

  /** Resolves once no settings job is writing, so an account folder can be removed. */
  async idle(): Promise<void> {
    await this.draining?.catch(() => {})
  }

  /** Before a launch: waits only for this account, and only when it is behind. */
  async current(profile: ClaudeProfileDescriptor): Promise<void> {
    await this.ready
    this.watchDefaultHome()
    const key = await this.currentKey()
    if (this.fresh.get(profile.accountId) !== key) {
      await this.request([profile])
    }
  }

  /** Every set-up account, selected or not, so idle accounts and System default stay current. */
  async syncAll(): Promise<void> {
    await this.ready
    const key = await this.currentKey()
    const behind = (await this.preparedProfiles()).filter(
      (profile) => this.fresh.get(profile.accountId) !== key
    )
    await this.request(behind)
  }

  private request(profiles: ClaudeProfileDescriptor[]): Promise<void> {
    const waits = profiles.map((profile) => {
      const id = profile.accountId
      this.removed.delete(id)
      let waiter = this.waiters.get(id)
      if (!waiter) {
        // Neither queued nor in the running job: queue it for the next one.
        waiter = createWaiter()
        this.waiters.set(id, waiter)
        this.queued.set(id, profile)
      }
      return waiter.done
    })
    this.drain()
    return Promise.all(waits).then(() => {})
  }

  private finish(accountId: string): void {
    this.waiters.get(accountId)?.settle()
    this.waiters.delete(accountId)
  }

  private drain(): void {
    if (this.draining || this.queued.size === 0) {
      return
    }
    this.draining = (async () => {
      while (this.queued.size > 0) {
        const batch = [...this.queued.values()]
        this.queued.clear()
        await this.syncBatch(batch)
      }
    })()
      .catch((error: unknown) => {
        console.warn('[claude-profile] Account settings sync failed:', error)
      })
      .finally(() => {
        this.draining = null
        this.drain()
      })
  }

  private async syncBatch(batch: ClaudeProfileDescriptor[]): Promise<void> {
    const base = await this.jobBase()
    const report = await this.run(
      { kind: 'settings', dataRoot: this.args.dataRoot, profiles: batch },
      base
    ).catch((error: unknown) => {
      console.warn('[claude-profile] Account settings sync failed:', error)
      return null
    })
    if (report && report.warnings.length > 0) {
      console.warn('[claude-profile] Account settings sync was incomplete:', report)
    }
    const incomplete = report ? incompleteAccounts(report) : null
    const key = freshnessKey(await this.baseSource(), await this.jobBase())
    for (const profile of batch) {
      const id = profile.accountId
      const source = report?.settingsSources?.[profile.home]
      if (this.removed.has(id)) {
        continue
      }
      if (!incomplete || incomplete.has(id) || source === undefined) {
        // A failure is never cached; the account's next launch or pass tries again.
        this.fresh.delete(id)
        this.finish(id)
        continue
      }
      const synced = freshnessKey(source, base)
      this.fresh.set(id, synced)
      if (synced === key) {
        this.finish(id)
      } else {
        // ~/.claude/settings.json changed while the job ran; its waiters wait for the newer copy.
        this.queued.set(id, profile)
      }
    }
  }

  private run(job: ClaudeProfileJobRequest, base: ClaudeProfileJobBase) {
    return serializeClaudeAccountSettingsWrites(() => this.args.runSetup({ ...job, ...base }))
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

  private async currentKey(): Promise<string> {
    return freshnessKey(await this.baseSource(), await this.jobBase())
  }

  /** The digest a sync of the current ~/.claude/settings.json reports. */
  private async baseSource(): Promise<string> {
    let text: string
    try {
      text = await readFile(join(this.defaultHome(), 'settings.json'), 'utf8')
    } catch (error) {
      return isDefinitiveAbsence(error) ? claudeSettingsSourceDigest(null) : 'unreadable'
    }
    try {
      const value: unknown = JSON.parse(text)
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        return claudeSettingsSourceDigest(Object.fromEntries(Object.entries(value)))
      }
    } catch {
      // A copy that does not parse never matches, so launches keep trying until it is fixed.
    }
    return 'unreadable'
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

  private syncAllInBackground(): void {
    this.syncAll().catch((error: unknown) => {
      console.warn('[claude-profile] Account settings sync failed:', error)
    })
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
