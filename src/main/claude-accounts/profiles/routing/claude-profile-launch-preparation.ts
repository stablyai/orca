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
import type { ClaudeProfileRouter, ClaudeProfileRouterSettings } from './claude-profile-router'
import { access } from 'node:fs/promises'
import { isClaudeProfileHomeDirectory } from '../claude-profile-homes'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { claudeProfileMissing, claudeProfileSetupFailed } from './claude-profile-launch-errors'

async function isPreparedClaudeProfile(profile: ClaudeProfileDescriptor): Promise<boolean> {
  if (!(await isClaudeProfileHomeDirectory(profile.home))) {
    return false
  }
  return access(claudeProfileMarkerPath(profile)).then(
    () => true,
    () => false
  )
}

/** First construction requires setup; a prepared profile keeps its existing bounded refresh behavior. */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setup: Promise<ClaudeProfileSetupReport>,
  check: Promise<string>,
  waitMs: number | null = 5_000,
  removed: () => boolean = () => false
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
  if (required || !(await isPreparedClaudeProfile(profile))) {
    const report = await refresh
    if (report?.outcome !== 'prepared') {
      throw claudeProfileSetupFailed()
    }
  } else if (status !== 'timeout' && waitMs !== null) {
    await withTimeout(refresh, waitMs, null)
  }
  // A removal that began meanwhile deletes the folder once setup ends: don't launch on it.
  if (removed()) {
    throw claudeProfileMissing()
  }
}

/** Serialize account removal against in-flight setup and concurrent removals for the same account. */
function createAccountRemovalLock() {
  const removals = new Map<string, Promise<void>>()
  const started = new Map<string, number>()
  const removalCount = (accountId: string): number => started.get(accountId) ?? 0
  return {
    wait: (accountId: string): Promise<void> | undefined => removals.get(accountId),
    /** Whether a removal of `accountId` was running when this was asked, or has started since. */
    removedSince(accountId: string): () => boolean {
      const [running, before] = [removals.has(accountId), removalCount(accountId)]
      return () => running || removalCount(accountId) !== before
    },
    async remove(
      dataRoot: string,
      accountId: string,
      keepHistory: boolean,
      pendingSetup: Promise<unknown> | undefined,
      homesCache: { invalidateAccountHomes: () => void }
    ): Promise<void> {
      started.set(accountId, removalCount(accountId) + 1)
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

  /** Whether a removal of `accountId` was running when this was asked, or has started since. */
  removedSince(accountId: string): () => boolean {
    return this.removalLock.removedSince(accountId)
  }

  /** `waitMs`: how long a prepared profile's refresh may hold the launch; null requires it. */
  async prepareLaunch(profile: ClaudeProfileDescriptor, waitMs?: number | null): Promise<void> {
    const removed = this.removedSince(profile.accountId)
    // Setting up after a removal began would recreate the folder; one that begins later waits.
    if (removed()) {
      throw claudeProfileMissing()
    }
    const setup = this.setUp(profile)
    const check = this.router.checkAddress(profile.accountId)
    await prepareClaudeProfileForLaunch(profile, setup, check, waitMs, removed)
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
    await this.removalLock.wait(profile.accountId)?.catch(() => {})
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
        ...(skipManagedHooks && { skipManagedHooks }),
        claudeVersion: claudeVersion ?? undefined,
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
