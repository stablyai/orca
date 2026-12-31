import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { automaticAccountSwitchAfter } from '#shared/settings/host-owned-settings'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
import { evaluatePayerDemand } from '#shared/agent-accounts/next-account-in-order'
import { hostCooldownPayer } from '#shared/agent-accounts/account-cooldown-codec'
import { switchDestinationBlock } from '#shared/agent-accounts/switch-destination'
import { getObservedAccountUsage } from '#shared/agent-usage/rate-limits/account-usage-observations'
import { usageSignedOutAt } from '#shared/agent-usage/rate-limits/usage-sign-out'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { readPausedAccountIds } from '#shared/settings/paused-accounts'
import { readAccountSoftUsageCap } from '#shared/settings/soft-usage-caps'
import { effectiveProviderCooldowns } from '#shared/settings/account-fallback-cooldowns'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import { resolveCodexPaneLaunchAccount } from '../../configuration/homes/codex-pane-launch-account'
import { codexEnvironmentOverridesLogin } from '../../structured/launch/codex-configured-launch-defaults'
import {
  CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE,
  codexHomePathsEqual
} from '../../../pty/host-env/codex-home'
import {
  automaticHostPick,
  hostSelectionId
} from '../../../providers/accounts/host-account-mutation-queue'
import { manualSoftCapOverrides } from '../../../providers/accounts/manual-soft-cap-override'
import type { ManagedRollbackDeps } from '../../../providers/accounts/automatic-switch-onward-cuts'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-switch-reason'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'

export type CodexResumeBlockedSelectionInput = {
  transcriptPath: string
  activeHome: string
  sourceHome: string
}

export type CodexSystemResume = { launchEnv?: NodeJS.ProcessEnv }

export function isCodexHostAccountBlocked(args: {
  accountId: string | null | undefined
  systemResume?: CodexSystemResume
  settings: Partial<GlobalSettings>
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  now: number
  /** Skip soft-cap checks for hard resume-refusal gates while still enforcing hard limits, pauses, and sign-outs. */
  ignoreSoftCap?: boolean
}): boolean {
  const { accountId, settings, observations, now } = args
  if (accountId === undefined) {
    return true
  }
  const account =
    accountId === null ? undefined : settings.codexManagedAccounts?.find((a) => a.id === accountId)
  if (
    accountId !== null &&
    (!account ||
      switchDestinationBlock(account, readPausedAccountIds(settings, 'codex')) !== undefined ||
      (account.signedOutAt ?? -Infinity) >= account.lastAuthenticatedAt)
  ) {
    return true
  }
  const latest = observations
    ? getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })
    : null
  const cd = effectiveProviderCooldowns(settings, 'codex', observations, now)
  const payers = [hostCooldownPayer('codex', accountId)]
  // Respect manual-pick suppressed windows (and disabled auto-switching) for soft caps while keeping hard limits strict.
  const rawSoftCap =
    !args.ignoreSoftCap && isAutomaticSwitchingOn(settings, 'codex')
      ? readAccountSoftUsageCap(settings, 'codex', accountId)
      : undefined
  const manual = manualSoftCapOverrides.resolve({
    provider: 'codex',
    accountId,
    floor: automaticAccountSwitchAfter(settings, 'codex'),
    isManualPick:
      accountId !== null &&
      accountId === hostSelectionId('codex', settings) &&
      automaticHostPick('codex', settings) !== accountId,
    cap: rawSoftCap,
    reading: latest,
    now,
    demand: { provider: 'codex', scope: 'all' }
  })
  const opts = {
    payers,
    cd,
    auth: account,
    staleMs: STALE_THRESHOLD_MS,
    retainStale: !!account,
    softCap: manual.beforeFloor ? undefined : rawSoftCap,
    suppressedSoftCapWindows: manual.suppressedSoftCapWindows
  }
  const spent =
    evaluatePayerDemand({ provider: 'codex', scope: 'all' }, latest, now, opts).status === 'spent'
  const signedOutAt = latest ? usageSignedOutAt(latest) : undefined
  // With no account to switch to, Codex can show its own limit on the original login.
  if (
    spent &&
    args.systemResume &&
    accountId === null &&
    settings.codexManagedAccounts?.length === 0 &&
    hostSelectionId('codex', settings) === null
  ) {
    const homeSignedOut =
      signedOutAt !== undefined || latest?.usageMetadata?.failureKind === 'missing-credentials'
    return (
      homeSignedOut &&
      !codexEnvironmentOverridesLogin(
        overlayEnvironmentVariables(process.env, args.systemResume.launchEnv, process.platform)
      )
    )
  }
  return spent || Boolean(account && (signedOutAt ?? -Infinity) >= account.lastAuthenticatedAt)
}

export function resolveCodexHostHomeOwner(
  launchCodexHomePath: string | null,
  systemCodexHomePath: string,
  settings: GlobalSettings
): string | null | undefined {
  if (
    launchCodexHomePath &&
    normalizeRuntimePathForComparison(launchCodexHomePath) ===
      normalizeRuntimePathForComparison(resolveOrcaManagedCodexHomePath())
  ) {
    return hostSelectionId('codex', settings)
  }
  return resolveCodexPaneLaunchAccount({
    launchCodexHomePath,
    systemCodexHomePath,
    settings,
    target: { runtime: 'host' }
  })?.accountId
}

export const isCodexHostHomeBlocked = (
  homePath: string | null,
  systemCodexHomePath: string,
  settings: GlobalSettings | undefined,
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  now: number,
  systemResume?: CodexSystemResume,
  ignoreSoftCap = false
): boolean =>
  !settings ||
  isCodexHostAccountBlocked({
    accountId: resolveCodexHostHomeOwner(homePath, systemCodexHomePath, settings),
    systemResume: codexHomePathsEqual(homePath, systemCodexHomePath) ? systemResume : undefined,
    settings,
    observations,
    now,
    ignoreSoftCap
  })

export function assertCodexAutomaticResumeOwnerEligible(args: {
  launchCodexHomePath: string | null
  systemCodexHomePath: string
  expectedSelectedAccountId: string | null | undefined
  systemResume?: CodexSystemResume
  requireSharing?: boolean
  automaticRedirect?: boolean
  settings: GlobalSettings | undefined
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  now: number
}): void {
  const { settings, expectedSelectedAccountId } = args
  if (args.automaticRedirect && settings && !isAutomaticSwitchingOn(settings, 'codex')) {
    throw new Error(
      'Automatic account switching was turned off. Reopen the terminal to resume on the original account.'
    )
  }
  if (args.requireSharing && (!settings || !isCodexHistorySharedAcrossAccounts(settings))) {
    throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
  }
  if (!settings || !isAutomaticSwitchingOn(settings, 'codex')) {
    return
  }
  if (
    (expectedSelectedAccountId !== undefined &&
      hostSelectionId('codex', settings) !== expectedSelectedAccountId) ||
    isCodexHostHomeBlocked(
      args.launchCodexHomePath,
      args.systemCodexHomePath,
      settings,
      args.observations,
      args.now,
      args.systemResume,
      true
    )
  ) {
    throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
  }
}

export function assertCrossHomeSharingAllowed(
  sourceHome: string,
  targetHome: string,
  settings: GlobalSettings | undefined
): boolean {
  const crosses =
    normalizeRuntimePathForComparison(sourceHome) !== normalizeRuntimePathForComparison(targetHome)
  if (crosses && (!settings || !isCodexHistorySharedAcrossAccounts(settings))) {
    throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
  }
  return crosses
}

export async function resolveEligibleSelectedCodexTarget(args: {
  sourceHome: string
  transcriptPath: string
  systemHomePath: string
  canAdvance: boolean
  systemResume?: CodexSystemResume
  getSettings: () => GlobalSettings | undefined
  resolveSelectedHome: () => string | null
  observations: () => ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  advanceBlockedSelection?: (input: CodexResumeBlockedSelectionInput) => Promise<boolean>
  now: () => number
}): Promise<{ selectedAccountCodexHome: string | null; targetHome: string; owner: string | null }> {
  let selectedAccountCodexHome = args.resolveSelectedHome()
  let targetHome = selectedAccountCodexHome ?? args.systemHomePath
  let current = args.getSettings()
  let owner = current
    ? resolveCodexHostHomeOwner(targetHome, args.systemHomePath, current)
    : undefined
  const blocked = (
    id: string | null | undefined,
    settings: GlobalSettings,
    ignoreSoftCap = false
  ) =>
    isCodexHostAccountBlocked({
      accountId: id,
      systemResume: selectedAccountCodexHome === null ? args.systemResume : undefined,
      settings,
      observations: args.observations(),
      now: args.now(),
      ignoreSoftCap
    })
  if (args.canAdvance && (!current || blocked(owner, current))) {
    await args.advanceBlockedSelection?.({
      transcriptPath: args.transcriptPath,
      activeHome: targetHome,
      sourceHome: args.sourceHome
    })
    current = args.getSettings()
    selectedAccountCodexHome = args.resolveSelectedHome()
    targetHome = selectedAccountCodexHome ?? args.systemHomePath
    owner = current
      ? resolveCodexHostHomeOwner(targetHome, args.systemHomePath, current)
      : undefined
  }
  // A soft cap prefers advancing to an uncapped account, but never refuses resume when real quota remains.
  if (
    !current ||
    !isCodexHistorySharedAcrossAccounts(current) ||
    owner === undefined ||
    blocked(owner, current, true)
  ) {
    throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
  }
  return { selectedAccountCodexHome, targetHome, owner }
}

export async function runAdvanceBlockedCodexSelectionForResume(
  input: CodexResumeBlockedSelectionInput,
  deps: {
    getInFlight: () => Promise<void> | null
    setInFlight: (flight: Promise<void> | null) => void
    settings: () => AccountSwitchSettings
    saveState: ManagedRollbackDeps['saveState']
    usageRateLimits: () => Pick<RateLimitService, 'cachedAccountUsage'> | null
    structuredAgentLaunchEnv: (settings: AccountSwitchSettings) => NodeJS.ProcessEnv
    selection: () =>
      | {
          accountMutationIdle: () => boolean
          selectHostAccountIfIdle: (
            accountId: string,
            beforeCommit: (stillIdle: () => boolean) => void
          ) => Promise<{ activeAccountId: string | null } | undefined> | undefined
        }
      | undefined
  }
): Promise<boolean> {
  const deadlineAt = Date.now() + 15_000
  const remaining = () => Math.max(1, deadlineAt - Date.now())
  const activeFlight = deps.getInFlight()
  if (activeFlight) {
    const joined = await withTimeoutResult(activeFlight, remaining())
    if (!joined.ok || deps.getInFlight() !== null) {
      return false
    }
  }
  const selection = deps.selection()
  const settings = deps.settings()
  const now = Date.now()
  if (
    !selection?.accountMutationIdle() ||
    !isAutomaticSwitchingOn(settings, 'codex') ||
    !isCodexHistorySharedAcrossAccounts(settings)
  ) {
    return false
  }
  const currentId = hostSelectionId('codex', settings)
  const observations = deps.usageRateLimits()?.cachedAccountUsage('codex', true)
  if (!isCodexHostAccountBlocked({ accountId: currentId, settings, observations, now })) {
    return true
  }
  let releaseFlight!: () => void
  const flight = new Promise<void>((resolve) => {
    releaseFlight = resolve
  })
  deps.setInFlight(flight)
  try {
    const [
      { MANAGED_ACCOUNT_LANES, createManagedRollbackRecorder, sameAutomaticSwitchSettings },
      { resolveNextHostAccountLogged }
    ] = await Promise.all([
      import('../../../providers/accounts/automatic-account-switch'),
      import('../../../providers/accounts/next-account-resolution')
    ])
    const superseded = new Error('Automatic resume selection superseded')
    const sameSettings = () =>
      sameAutomaticSwitchSettings('codex', settings, deps.settings(), MANAGED_ACCOUNT_LANES.codex)
    const isStillCurrent = () => selection.accountMutationIdle() && sameSettings()
    const activeHome =
      currentId === null
        ? getSystemCodexHomePath()
        : (settings.codexManagedAccounts?.find((a) => a.id === currentId)?.managedHomePath ??
          input.activeHome)
    const accountHome = { variable: 'CODEX_HOME', path: input.sourceHome } as const
    const next = await withTimeoutResult(
      resolveNextHostAccountLogged({
        provider: 'codex',
        settings,
        observations,
        cooldowns: settings.accountCooldowns?.codex,
        launchEnv: { ...process.env, ...deps.structuredAgentLaunchEnv(settings) },
        activeAccount: { id: currentId, home: activeHome },
        affectedChats: [{ accountHome, transcriptPath: input.transcriptPath }],
        recordsRenewed: true,
        now,
        assertCurrent: () => {
          if (!isStillCurrent() || Date.now() >= deadlineAt) {
            throw superseded
          }
        }
      }),
      remaining()
    )
    if (!next.ok || !('candidate' in next.value) || !isStillCurrent()) {
      return false
    }
    const candidateId = next.value.candidate.id
    const { renewed } = next.value
    const current = () => sameSettings() && Date.now() < deadlineAt
    const io = { ...deps, now: Date.now }
    const rec = createManagedRollbackRecorder('codex', io, current, superseded, renewed)
    const selectP = selection.selectHostAccountIfIdle(candidateId, rec.beforeCommit)
    const sameHost = () => hostSelectionId('codex', deps.settings()) === currentId
    rec.watchTimeout(selectP, candidateId, sameHost)
    const moved = selectP ? await withTimeoutResult(selectP, remaining()) : null
    return Boolean(moved?.ok && moved.value?.activeAccountId === candidateId)
  } catch {
    return false
  } finally {
    if (deps.getInFlight() === flight) {
      deps.setInFlight(null)
    }
    releaseFlight()
  }
}
