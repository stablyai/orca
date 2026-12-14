import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { subscriptionSpentUntil } from '../../../../shared/agent-accounts/next-account-in-order'
import { switchDestinationBlock } from '../../../../shared/agent-accounts/switch-destination'
import { getObservedAccountUsage } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { usageSignedOutAt } from '../../../../shared/agent-usage/rate-limits/usage-sign-out'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { readPausedAccountIds } from '../../../../shared/settings/paused-accounts'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { resolveCodexPaneLaunchAccount } from '../../configuration/homes/codex-pane-launch-account'
import { CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE } from '../../../ipc/pty/host-env/codex-home'
import { hostSelectionId } from '../../../providers/accounts/host-account-mutation-queue'
import { hostCooldownAccountKey } from '../../../providers/accounts/next-account-resolution'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-switch-reason'
import type { RateLimitService } from '../../../rate-limits/service/rate-limit-service'
import { STALE_THRESHOLD_MS } from '../../../rate-limits/service/service-types'

export type CodexResumeBlockedSelectionInput = {
  transcriptPath: string
  activeHome: string
  sourceHome: string
}

type CodexResumeEligibilitySettings = Partial<
  Pick<
    GlobalSettings,
    | 'accountCooldowns'
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
    | 'codexManagedAccounts'
    | 'pausedAccounts'
  >
>

const codexResumeDispatchValidators = new WeakMap<AgentProviderSessionMetadata, () => void>()

export function setCodexResumeDispatchValidator(
  providerSession: AgentProviderSessionMetadata,
  validate: (() => void) | null
): void {
  if (validate) {
    codexResumeDispatchValidators.set(providerSession, validate)
  } else {
    codexResumeDispatchValidators.delete(providerSession)
  }
}

export function validateCodexResumeDispatch(
  providerSession: AgentProviderSessionMetadata | undefined
): void {
  if (providerSession) {
    codexResumeDispatchValidators.get(providerSession)?.()
  }
}

export function isCodexHostAccountBlocked(args: {
  accountId: string | null | undefined
  settings: CodexResumeEligibilitySettings
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  now: number
}): boolean {
  const { accountId, settings, observations, now } = args
  if (accountId === undefined) {
    return true
  }
  const until = settings.accountCooldowns?.codex?.[hostCooldownAccountKey('codex', accountId)]
  if (typeof until === 'number' && Number.isFinite(until) && until > now) {
    return true
  }
  const account =
    accountId === null ? undefined : settings.codexManagedAccounts?.find((a) => a.id === accountId)
  if (
    accountId !== null &&
    (!account ||
      switchDestinationBlock(account, readPausedAccountIds(settings, 'codex')) !== undefined ||
      (account.signedOutAt !== undefined && account.lastAuthenticatedAt <= account.signedOutAt))
  ) {
    return true
  }
  const latest = observations
    ? getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })
    : null
  const reading = latest && now - latest.updatedAt <= STALE_THRESHOLD_MS ? latest : null
  if (subscriptionSpentUntil(reading, undefined, now) !== undefined) {
    return true
  }
  const signedOutAt = account && latest ? usageSignedOutAt(latest) : undefined
  return Boolean(account && signedOutAt !== undefined && account.lastAuthenticatedAt <= signedOutAt)
}

export function resolveCodexHostHomeOwner(
  launchCodexHomePath: string | null,
  systemCodexHomePath: string,
  settings: GlobalSettings
): string | null | undefined {
  return resolveCodexPaneLaunchAccount({
    pinnedByResume: true,
    launchCodexHomePath,
    systemCodexHomePath,
    settings,
    target: { runtime: 'host' }
  })?.accountId
}

export function assertCodexAutomaticResumeOwnerEligible(args: {
  launchCodexHomePath: string | null
  systemCodexHomePath: string
  expectedSelectedAccountId: string | null | undefined
  settings: GlobalSettings | undefined
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined
  now: number
}): void {
  const { settings, expectedSelectedAccountId } = args
  if (!settings || settings.automaticAccountSwitching !== true) {
    return
  }
  const owner = resolveCodexHostHomeOwner(
    args.launchCodexHomePath,
    args.systemCodexHomePath,
    settings
  )
  if (
    (expectedSelectedAccountId !== undefined &&
      hostSelectionId('codex', settings) !== expectedSelectedAccountId) ||
    isCodexHostAccountBlocked({
      accountId: owner,
      settings,
      observations: args.observations,
      now: args.now
    })
  ) {
    throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
  }
}

export async function runAdvanceBlockedCodexSelectionForResume(
  input: CodexResumeBlockedSelectionInput,
  deps: {
    getInFlight: () => Promise<void> | null
    setInFlight: (flight: Promise<void> | null) => void
    settings: () => AccountSwitchSettings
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
    settings.automaticAccountSwitching !== true ||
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
      { MANAGED_ACCOUNT_LANES, sameAutomaticSwitchSettings },
      { resolveNextHostAccountLogged }
    ] = await Promise.all([
      import('../../../providers/accounts/automatic-account-switch'),
      import('../../../providers/accounts/next-account-resolution')
    ])
    const superseded = new Error('Automatic resume selection superseded')
    const sameSettings = () =>
      sameAutomaticSwitchSettings('codex', settings, deps.settings(), MANAGED_ACCOUNT_LANES.codex)
    const isStillCurrent = () => selection.accountMutationIdle() && sameSettings()
    const next = await withTimeoutResult(
      resolveNextHostAccountLogged({
        provider: 'codex',
        settings,
        observations,
        cooldowns: settings.accountCooldowns?.codex,
        launchEnv: { ...process.env, ...deps.structuredAgentLaunchEnv(settings) },
        activeAccount: { id: currentId, home: input.activeHome },
        affectedChats: [
          {
            accountHome: { variable: 'CODEX_HOME', path: input.sourceHome },
            transcriptPath: input.transcriptPath
          }
        ],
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
    const selectP = selection.selectHostAccountIfIdle(candidateId, (stillIdle) => {
      if (!stillIdle() || !sameSettings() || Date.now() >= deadlineAt) {
        throw superseded
      }
    })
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
