import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  isHookStartupQuitting,
  pendingAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { hostSkipsClaudePermissionGuard } from '../../../claude/hooks/claude-permission-hook-placement'
import { isWindowsClaudeHookHelperBlocked } from '../../../claude/hooks/windows-hook-helper-state'
import { resolveClaudeCommandAsync } from '../../../codex-cli/command'
import { runClaudeProfileSetupInWorker } from '../setup/claude-profile-setup-worker'
import type { ClaudeProfileRouter, ClaudeProfileRouterSettings } from './claude-profile-router'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'
import { unsharedMessage } from './claude-profile-launch-route'

export { prepareClaudeAccount, prepareClaudeLaunchRoute } from './claude-profile-launch-route'

/** Names what a folder switch could not share, so the user can fix that item. */
/** First construction requires setup; a prepared profile keeps its existing bounded refresh behavior. */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setup: Promise<ClaudeProfileSetupReport>,
  check: Promise<string>,
  waitMs: number | null = 5_000,
  /** A new config folder must be shared from before launch, not after. */
  sourceChanged = false
): Promise<void> {
  const refresh = setup.catch((error: unknown) => {
    console.warn('[claude-profile] Account refresh failed:', error)
    return null
  })
  const status = await withTimeout(check, 2000, 'timeout')
  if (status === 'failed') {
    throw claudeProfileSetupFailed()
  }
  const required = sourceChanged || (waitMs === null && status !== 'timeout')
  if (required || !isDirectory(profile.home) || !existsSync(claudeProfileMarkerPath(profile))) {
    const report = await refresh
    // A usable profile still holding links into its old folder has not finished switching.
    if (report?.outcome !== 'prepared' || report.switchPending) {
      throw claudeProfileSetupFailed(unsharedMessage(report))
    }
    return
  }
  if (status !== 'timeout' && waitMs !== null) {
    await withTimeout(refresh, waitMs, null)
  }
}

/** Serialize account removal against in-flight setup and concurrent removals for the same account. */
function createAccountRemovalLock() {
  const removals = new Map<string, Promise<void>>()
  const generations = new Map<string, number>()
  return {
    wait: (accountId: string): Promise<void> | undefined => removals.get(accountId),
    generation: (accountId: string): number => generations.get(accountId) ?? 0,
    async remove(
      dataRoot: string,
      accountId: string,
      keepHistory: boolean,
      pendingSetup: Promise<unknown> | undefined,
      homesCache: { invalidateAccountHomes: () => void }
    ): Promise<void> {
      generations.set(accountId, (generations.get(accountId) ?? 0) + 1)
      const previous = removals.get(accountId)
      const run = (async () => {
        await previous?.catch(() => {})
        await pendingSetup?.catch(() => {})
        try {
          await removeClaudeAccountFolder(dataRoot, accountId, keepHistory)
        } finally {
          homesCache.invalidateAccountHomes()
        }
      })()
      removals.set(accountId, run)
      try {
        await run
      } finally {
        if (removals.get(accountId) === run) {
          removals.delete(accountId)
        }
      }
    }
  }
}

export type ClaudeSetupRunner = typeof runClaudeProfileSetupInWorker

export class ClaudeProfileSetup {
  private readonly deferredHooks = new Set<string>()
  private readonly setups = new Map<string, Promise<ClaudeProfileSetupReport>>()
  private readonly releases = new Map<string, Promise<ClaudeProfileSetupReport>>()
  private readonly removalLock = createAccountRemovalLock()

  constructor(
    private readonly args: {
      dataRoot: string
      getSettings: () => ClaudeProfileRouterSettings
      runSetup?: ClaudeSetupRunner
    },
    private readonly router: ClaudeProfileRouter,
    private readonly envReady: Promise<unknown>,
    private readonly homesCache: { invalidateAccountHomes: () => void }
  ) {}

  waitRemoval(accountId: string): Promise<void> | undefined {
    return this.removalLock.wait(accountId)
  }

  removeAccount(accountId: string, check?: Promise<unknown>): Promise<void> {
    this.deferredHooks.delete(accountId)
    const pending = this.setups.get(accountId) ?? this.releases.get(accountId)
    return this.removalLock.remove(
      this.args.dataRoot,
      accountId,
      Boolean(this.router.savedAccount(accountId)),
      Promise.allSettled([pending, check && withTimeout(check, 60_000, undefined)]),
      this.homesCache
    )
  }

  setUpInBackground(profile: ClaudeProfileDescriptor): void {
    this.setUp(profile).catch((error: unknown) => {
      console.warn('[claude-profile] Account setup failed:', error)
    })
  }

  resumeDeferredHooks(): void {
    if (!this.deferredHooks.size || pendingAgentHookBirthProof() || isHookStartupQuitting()) {
      return
    }
    const profile = this.router.selectedProfile()
    if (!profile) {
      return
    }
    const id = profile.accountId
    if (
      !this.removalLock.wait(id) &&
      !this.setups.has(id) &&
      this.deferredHooks.has(id) &&
      isAgentStatusHooksEnabledForAgent(this.args.getSettings(), 'claude')
    ) {
      void this.setUp(profile, true).catch((error: unknown) => {
        console.warn('[claude-profile] Deferred hook setup failed:', error)
      })
    }
  }

  /** Reuse in-flight setup per account while its config folders are unchanged. */
  setUp(
    profile: ClaudeProfileDescriptor,
    resumeHooksOnly = false,
    onlyIfExisting = false
  ): Promise<ClaudeProfileSetupReport> {
    const id = profile.accountId
    if (resumeHooksOnly) {
      const running = this.releases.get(id)
      if (running) {
        return running
      }
      const { accountConfigDir } = this.router.configDirs.setupDirs(id)
      const run = this.runSetup(profile, true, false, accountConfigDir, () => false).finally(() =>
        this.releases.delete(id)
      )
      this.releases.set(id, run)
      return run
    }
    const gen = this.removalLock.generation(id)
    const cancelled = (): boolean => this.removalLock.generation(id) !== gen
    return this.router.configDirs
      .setUpOnce(
        id,
        this.setups,
        (accountConfigDir) =>
          this.runSetup(profile, false, onlyIfExisting, accountConfigDir, cancelled),
        () =>
          cancelled()
            ? Promise.resolve({ outcome: 'refused', surfaces: {}, warnings: [] })
            : this.setUp(profile, false, onlyIfExisting),
        onlyIfExisting
      )
      .finally(() => {
        if (this.deferredHooks.has(id)) {
          this.resumeDeferredHooks()
        }
      })
  }

  private async runSetup(
    profile: ClaudeProfileDescriptor,
    resumeHooksOnly: boolean,
    onlyIfExisting: boolean,
    accountConfigDir: string | undefined,
    cancelled: () => boolean
  ): Promise<ClaudeProfileSetupReport> {
    // Captured before any await: the job started first never waits on the later one.
    const check = this.router.checkAddress(profile.accountId)
    const other = (resumeHooksOnly ? this.setups : this.releases).get(profile.accountId)
    await this.removalLock.wait(profile.accountId)?.catch(() => {})
    if (other) {
      await other.catch(() => {})
    }
    if (cancelled()) {
      return { outcome: 'refused', surfaces: {}, warnings: [] }
    }
    if (onlyIfExisting && !(await stat(profile.home).catch(() => null))?.isDirectory()) {
      return { outcome: 'prepared', surfaces: {}, warnings: [] }
    }
    await this.envReady
    if ((await withTimeout(check, 60_000, 'timeout')) === 'timeout' || cancelled()) {
      return { outcome: 'refused', surfaces: {}, warnings: [] }
    }
    const settings = this.args.getSettings()
    const proof = pendingAgentHookBirthProof()
    const hooks = !proof && isAgentStatusHooksEnabledForAgent(settings, 'claude')
    const skipManagedHooks = !!proof || (settings.agentHookAdmission?.version === 3 && !hooks)
    if (proof) {
      void proof.then(() => this.resumeDeferredHooks())
    }
    const claudeVersion = hooks
      ? await probeRecentClaudeCliVersion(await resolveClaudeCommandAsync())
      : null
    const skipsPermissionGuard = hooks && (await hostSkipsClaudePermissionGuard(settings))
    if (
      resumeHooksOnly &&
      (!hooks ||
        isHookStartupQuitting() ||
        this.removalLock.wait(profile.accountId) ||
        this.router.selectedProfile()?.accountId !== profile.accountId ||
        !isAgentStatusHooksEnabledForAgent(this.args.getSettings(), 'claude'))
    ) {
      return { outcome: 'refused', surfaces: {}, warnings: [] }
    }
    try {
      const report = await (this.args.runSetup ?? runClaudeProfileSetupInWorker)({
        dataRoot: this.args.dataRoot,
        profile,
        userHome: this.router.userHome,
        userConfigDir: this.router.configDirs.setupDirs(profile.accountId).userConfigDir,
        accountConfigDir,
        hooks,
        ...(resumeHooksOnly && { resumeHooksOnly }),
        ...(skipManagedHooks && { skipManagedHooks }),
        claudeVersion: claudeVersion ?? undefined,
        ...(skipsPermissionGuard && { skipsPermissionGuard }),
        ...(isWindowsClaudeHookHelperBlocked() ? { windowsHookHelperBlocked: true } : {})
      })
      if (report.outcome === 'prepared') {
        if (!skipManagedHooks) {
          if (
            report.surfaces.hooks === 'merged' &&
            report.surfaces['settings.json'] !== 'failed' &&
            report.surfaces['settings.local.json'] !== 'failed'
          ) {
            this.deferredHooks.delete(profile.accountId)
          }
          await getClaudeAgentViewService(this.args.dataRoot).prepareProfile(profile.home)
        } else if (!this.removalLock.wait(profile.accountId)) {
          this.deferredHooks.add(profile.accountId)
        }
      }
      if (report.outcome === 'refused' || report.warnings.length > 0) {
        console.warn('[claude-profile] Account setup was incomplete:', report)
      }
      return report
    } finally {
      this.homesCache.invalidateAccountHomes()
    }
  }
}
