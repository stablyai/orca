import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { dedupeInFlightRun } from '../../../../shared/concurrency/in-flight-run-dedupe'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import { captureAgentHookLaunch } from '../../../agent-hooks/installation/agent-hook-launch-state'
import {
  isHookStartupQuitting,
  pendingAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  claudeHasPermissionGuardSkip,
  probeRecentClaudeCliVersion
} from '../../../claude/cli-capabilities/claude-hook-event-versions'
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
  private readonly writes = new Map<string, Promise<void>>()
  private readonly terminalHooks = new Map<string, () => boolean>()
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
    this.terminalHooks.delete(accountId)
    const pending = this.writes.get(accountId)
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

  /** Reuse in-flight setup per account. */
  setUp(
    profile: ClaudeProfileDescriptor,
    resumeHooksOnly = false
  ): Promise<ClaudeProfileSetupReport> {
    const id = profile.accountId
    const start = () => {
      // Capture before queueing. A later removal waits for this write.
      const removal = this.removalLock.wait(id)
      const launch = resumeHooksOnly ? captureAgentHookLaunch('claude') : undefined
      return runKeyedSerializedOperation(this.writes, id, async () => {
        await removal?.catch(() => {})
        return this.runSetup(profile, launch)
      })
    }
    return resumeHooksOnly ? start() : dedupeInFlightRun(this.setups, id, start)
  }

  async updateTerminalApproval(
    profile: ClaudeProfileDescriptor,
    retire: boolean,
    current: () => boolean
  ): Promise<void> {
    const id = profile.accountId
    const launched = this.terminalHooks.get(id)
    if (!launched?.()) {
      return
    }
    const valid = () =>
      current() &&
      launched() &&
      this.terminalHooks.get(id) === launched &&
      this.router.selectedProfile()?.accountId === id
    await runKeyedSerializedOperation(this.writes, id, async () => {
      if (valid()) {
        const { updateClaudeProfileApproval } =
          await import('../../../claude/hooks/claude-installed-approval')
        await updateClaudeProfileApproval(profile.home, retire, valid)
      }
    })
  }

  private async runSetup(
    profile: ClaudeProfileDescriptor,
    launch?: () => boolean
  ): Promise<ClaudeProfileSetupReport> {
    const check = this.router.checkAddress(profile.accountId)
    await this.envReady
    if ((await withTimeout(check, 60_000, 'timeout')) === 'timeout') {
      return { outcome: 'refused', surfaces: {}, warnings: [] }
    }
    const settings = this.args.getSettings()
    const hooks =
      launch?.() === true &&
      !pendingAgentHookBirthProof() &&
      isAgentStatusHooksEnabledForAgent(settings, 'claude')
    const claudeVersion = hooks
      ? await probeRecentClaudeCliVersion(await resolveClaudeCommandAsync())
      : null
    const skipsPermissionGuard = hooks && (await hostSkipsClaudePermissionGuard(settings))
    if (
      launch &&
      (!hooks ||
        !launch() ||
        isHookStartupQuitting() ||
        this.removalLock.wait(profile.accountId) ||
        this.router.selectedProfile()?.accountId !== profile.accountId ||
        !isAgentStatusHooksEnabledForAgent(this.args.getSettings(), 'claude'))
    ) {
      return { outcome: 'refused', surfaces: {}, warnings: [] }
    }
    if (launch) {
      this.terminalHooks.delete(profile.accountId)
    }
    try {
      const report = await (this.args.runSetup ?? runClaudeProfileSetupInWorker)({
        dataRoot: this.args.dataRoot,
        profile,
        userHome: this.router.userHome,
        userConfigDir: this.router.userConfigDir(),
        hooks,
        ...(hooks ? { resumeHooksOnly: true } : { skipManagedHooks: true }),
        claudeVersion: claudeVersion ?? undefined,
        ...(skipsPermissionGuard && { skipsPermissionGuard }),
        ...(isWindowsClaudeHookHelperBlocked() ? { windowsHookHelperBlocked: true } : {})
      })
      if (report.outcome === 'prepared' && launch) {
        if (
          launch() &&
          report.surfaces.hooks === 'merged' &&
          claudeHasPermissionGuardSkip(claudeVersion) &&
          !this.removalLock.wait(profile.accountId)
        ) {
          this.terminalHooks.set(profile.accountId, launch)
        }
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
