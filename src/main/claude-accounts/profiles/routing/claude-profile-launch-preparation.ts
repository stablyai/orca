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
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'

/** First construction requires setup; a prepared profile keeps its existing bounded refresh behavior. */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setup: Promise<ClaudeProfileSetupReport>,
  check: Promise<string>,
  waitMs: number | null = 5_000
): Promise<void> {
  const refresh = setup.catch((error: unknown) => {
    console.warn('[claude-profile] Account refresh failed:', error)
    return null
  })
  const status = await withTimeout(check, 2000, 'timeout')
  if (status === 'failed') {
    throw claudeProfileSetupFailed()
  }
  const required = waitMs === null && status !== 'timeout'
  if (required || !isDirectory(profile.home) || !existsSync(claudeProfileMarkerPath(profile))) {
    const report = await refresh
    if (report?.outcome !== 'prepared') {
      throw claudeProfileSetupFailed()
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
  return {
    wait: (accountId: string): Promise<void> | undefined => removals.get(accountId),
    async remove(
      dataRoot: string,
      accountId: string,
      keepHistory: boolean,
      pendingSetup: Promise<unknown> | undefined,
      homesCache: { invalidateAccountHomes: () => void }
    ): Promise<void> {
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

  removeAccount(accountId: string, check?: Promise<unknown>): Promise<void> {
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

  async prepareTerminalHooks(profile: ClaudeProfileDescriptor, waitMs = 1_000): Promise<void> {
    // A previous profile refresh may already have exhausted the launch wait.
    const refreshing = this.setups.has(profile.accountId)
    const hooks = this.setUp(profile, true).catch((error: unknown) => {
      console.warn('[claude-profile] Terminal hook setup failed:', error)
    })
    if (!refreshing) {
      await withTimeout(hooks, Math.min(waitMs, 1_000), undefined)
    }
  }

  /** Reuse in-flight setup per account. */
  setUp(
    profile: ClaudeProfileDescriptor,
    resumeHooksOnly = false
  ): Promise<ClaudeProfileSetupReport> {
    const jobs = resumeHooksOnly ? this.releases : this.setups
    const running = jobs.get(profile.accountId)
    if (running) {
      return running
    }
    const run = this.runSetup(profile, resumeHooksOnly).finally(() => {
      jobs.delete(profile.accountId)
    })
    jobs.set(profile.accountId, run)
    return run
  }

  private async runSetup(
    profile: ClaudeProfileDescriptor,
    resumeHooksOnly: boolean
  ): Promise<ClaudeProfileSetupReport> {
    // Captured before any await: the job started first never waits on the later one.
    const check = this.router.checkAddress(profile.accountId)
    const other = (resumeHooksOnly ? this.setups : this.releases).get(profile.accountId)
    await this.removalLock.wait(profile.accountId)?.catch(() => {})
    if (other) {
      await other.catch(() => {})
    }
    await this.envReady
    if ((await withTimeout(check, 60_000, 'timeout')) === 'timeout') {
      return { outcome: 'refused', surfaces: {}, warnings: [] }
    }
    const settings = this.args.getSettings()
    const hooks =
      resumeHooksOnly &&
      !pendingAgentHookBirthProof() &&
      isAgentStatusHooksEnabledForAgent(settings, 'claude')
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
        userConfigDir: this.router.userConfigDir(),
        hooks,
        ...(resumeHooksOnly && { resumeHooksOnly }),
        ...(!hooks && { skipManagedHooks: true }),
        claudeVersion: claudeVersion ?? undefined,
        ...(skipsPermissionGuard && { skipsPermissionGuard }),
        ...(isWindowsClaudeHookHelperBlocked() ? { windowsHookHelperBlocked: true } : {})
      })
      if (hooks && report.outcome === 'prepared') {
        await getClaudeAgentViewService(this.args.dataRoot).prepareProfile(profile.home)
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
