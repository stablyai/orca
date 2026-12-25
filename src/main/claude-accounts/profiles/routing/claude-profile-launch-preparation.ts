import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  isHookStartupQuitting,
  pendingAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { isWindowsClaudeHookHelperBlocked } from '../../../claude/hooks/windows-hook-helper-state'
import { resolveClaudeCommandAsync } from '../../../codex-cli/command'
import { runClaudeProfileSetupInWorker } from '../setup/claude-profile-setup-worker'
import { createAccountRemovalLock } from './claude-account-removal-lock'
import type { ClaudeProfileRouter } from './claude-profile-router'
import type { ClaudeProfileRouterSettings } from './claude-profile-router-settings'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import {
  CLAUDE_BOUND_POINTER_REFUSED,
  claudeBoundPointerPath,
  claudeProfileMarkerPath,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'
import { CLAUDE_PROFILE_SETUP_FAILED_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-profile-routing'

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

/** Drops the setup marker now and again once any running setup ends, which may write it back, so
 *  the next launch takes the strict path. */
export async function invalidateProfileSetup(
  profile: ClaudeProfileDescriptor,
  running: Promise<unknown> | undefined
): Promise<void> {
  await rm(claudeProfileMarkerPath(profile), { force: true })
  await running?.catch(() => undefined)
  await rm(claudeProfileMarkerPath(profile), { force: true })
}

/** Strict prepares run one at a time per account, and other prepares and launches wait for them,
 *  so none trusts a marker a strict prepare is about to drop. */
export function createStrictPrepareLock() {
  const runs = new Map<string, Promise<unknown>>()
  /** Runs a launch's own setup check after strict prepares. One that starts meanwhile may drop the
   *  marker the check trusted, so the launch waits for it and fails with it. */
  async function guard<T>(accountId: string, task: () => Promise<T>): Promise<T> {
    await runs.get(accountId)?.catch(() => undefined)
    const result = await task()
    for (let run = runs.get(accountId); run;) {
      await run
      const next = runs.get(accountId)
      run = next === run ? undefined : next
    }
    return result
  }
  return {
    guard,
    /** strict first drops the earlier setup's marker; setup must end prepared either way. */
    async prepare(
      profile: ClaudeProfileDescriptor,
      strict: boolean,
      setup: Pick<ClaudeProfileSetup, 'setUp' | 'running'>
    ): Promise<string> {
      const { accountId } = profile
      const prepared = async () => {
        const report = await setup.setUp(profile).catch(() => null)
        if (report?.outcome !== 'prepared') {
          throw new Error(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
        }
        return profile.home
      }
      if (!strict) {
        return guard(accountId, prepared)
      }
      const previous = runs.get(accountId)
      // Open bound terminals refuse `claude` until this setup succeeds, then get the home back.
      const bound = claudeBoundPointerPath(dirname(dirname(profile.home)), accountId)
      const run = (async () => {
        await previous?.catch(() => undefined)
        const pointed = existsSync(bound)
        if (pointed) {
          writeFileAtomically(bound, CLAUDE_BOUND_POINTER_REFUSED, { mode: 0o600 })
        }
        await invalidateProfileSetup(profile, setup.running(accountId))
        const home = await prepared()
        if (pointed) {
          writeFileAtomically(bound, home, { mode: 0o600 })
        }
        return home
      })()
      runs.set(accountId, run)
      try {
        return await run
      } finally {
        if (runs.get(accountId) === run) {
          runs.delete(accountId)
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
  private readonly removalLock = createAccountRemovalLock((id) =>
    Boolean(this.router.savedAccount(id))
  )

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

  /** Throws if a pending removal deleted the account. */
  settleRemoval(accountId: string): Promise<void> {
    return this.removalLock.settle(accountId)
  }

  removeAccount(
    accountId: string,
    check?: Promise<unknown>,
    onDeleted?: () => void
  ): Promise<void> {
    this.deferredHooks.delete(accountId)
    const pending = this.setups.get(accountId) ?? this.releases.get(accountId)
    return this.removalLock.remove(
      this.args.dataRoot,
      accountId,
      Promise.allSettled([pending, check && withTimeout(check, 60_000, undefined)]),
      this.homesCache,
      onDeleted
    )
  }

  running(accountId: string): Promise<unknown> | undefined {
    return this.setups.get(accountId)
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
      !this.removalLock.pending(id) &&
      !this.setups.has(id) &&
      this.deferredHooks.has(id) &&
      isAgentStatusHooksEnabledForAgent(this.args.getSettings(), 'claude')
    ) {
      void this.setUp(profile, true).catch((error: unknown) => {
        console.warn('[claude-profile] Deferred hook setup failed:', error)
      })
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
      if (!resumeHooksOnly && this.deferredHooks.has(profile.accountId)) {
        this.resumeDeferredHooks()
      }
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
    await this.removalLock.settle(profile.accountId)
    if (other) {
      await other.catch(() => {})
    }
    await this.envReady
    if ((await withTimeout(check, 60_000, 'timeout')) === 'timeout') {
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
    if (
      resumeHooksOnly &&
      (!hooks ||
        isHookStartupQuitting() ||
        this.removalLock.pending(profile.accountId) ||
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
        ...(skipManagedHooks && { skipManagedHooks }),
        claudeVersion: claudeVersion ?? undefined,
        historyIsolated: this.router.savedAccount(profile.accountId)?.historyIsolated === true,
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
        } else if (!this.removalLock.pending(profile.accountId)) {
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
