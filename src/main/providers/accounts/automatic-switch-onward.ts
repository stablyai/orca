import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  automaticAccountSwitchAfter,
  readAutomaticAccountSwitchHandledCuts,
  type AutomaticAccountSwitchProvider,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../antigravity/agy-account-selection'
import {
  ANTIGRAVITY_AUTH_ACCOUNT_IDS,
  normalizeAntigravityHitAccountId
} from '../../antigravity/agy-usage-limit-accounts'
import {
  readUsageLimitOnwardFailure,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  usageLimitContinueIdentity,
  type HostUsageLimitCut,
  type UsageLimitOnwardFailureReason
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import { hostSelectionId } from './host-account-mutation-queue'
import type { AccountSwitchSettings } from './automatic-switch-reason'
import type { AutomaticSwitchAdapter, AutomaticSwitchProvider } from './automatic-switch-adapter'

const BUSINESS_PREFIX = `${ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness}:`

const stripBusinessPrefix = (id: string | undefined): string | undefined =>
  id?.startsWith(BUSINESS_PREFIX) ? id.slice(BUSINESS_PREFIX.length) : id

export const automaticSwitchOutMarker = (cutId: string, accountId: string): string =>
  `${cutId}:out:${accountId}`

export const automaticSwitchStopMarker = (cutId: string): string => `${cutId}:stop`

export const countAutomaticSwitchOutMarkers = (handled: ReadonlySet<string>, cutId: string) =>
  [...handled].filter((entry) => entry.startsWith(`${cutId}:out:`)).length

export function automaticSwitchOutAccountIds(
  handled: ReadonlySet<string>,
  cutId: string
): Set<string> {
  const prefix = `${cutId}:out:`
  const ids = new Set<string>()
  for (const entry of handled) {
    if (entry.startsWith(prefix)) {
      ids.add(entry.slice(prefix.length))
    }
  }
  return ids
}

export const onwardSwitchMaxHops = (accountCount?: number): number =>
  accountCount === undefined
    ? USAGE_LIMIT_CONTINUE_CHAIN_LIMIT
    : Math.min(USAGE_LIMIT_CONTINUE_CHAIN_LIMIT, Math.max(0, accountCount - 1))

export function isOnwardSwitchCutEligible(
  handled: ReadonlySet<string>,
  cutId: string,
  accountId: string,
  accountCount?: number,
  failedHops?: number
): boolean {
  const outCount = countAutomaticSwitchOutMarkers(handled, cutId)
  return (
    handled.has(cutId) &&
    !handled.has(automaticSwitchStopMarker(cutId)) &&
    !handled.has(automaticSwitchOutMarker(cutId, accountId)) &&
    outCount < onwardSwitchMaxHops(accountCount) &&
    (failedHops === undefined || outCount < failedHops)
  )
}

export const resolveOnwardHostAccount = (
  settings: AutomaticAccountSwitchSettings,
  provider: AutomaticAccountSwitchProvider,
  selectedId: string | null | undefined,
  cutId: string,
  failedAccountId: string | undefined,
  accountCount?: number,
  failedHops?: number
): string | undefined =>
  selectedId &&
  (failedAccountId === undefined || failedAccountId === selectedId) &&
  isOnwardSwitchCutEligible(
    readAutomaticAccountSwitchHandledCuts(settings, provider),
    cutId,
    selectedId,
    accountCount,
    failedHops
  )
    ? selectedId
    : undefined

export function isSignedOutContinueBlockedOnHost(
  settings: AutomaticAccountSwitchSettings,
  provider: AutomaticAccountSwitchProvider,
  selectedId: string | null | undefined,
  authAt: number,
  signedOutAt: number,
  failedAccountId: string | undefined,
  cutId: string,
  reason: UsageLimitOnwardFailureReason = 'notSignedIn',
  failedHops?: number
): boolean {
  if (selectedId === undefined) {
    return true
  }
  if (failedAccountId !== undefined) {
    return (
      selectedId === failedAccountId && (reason === 'modelUnavailable' || authAt <= signedOutAt)
    )
  }
  const handled = readAutomaticAccountSwitchHandledCuts(settings, provider)
  const after = automaticAccountSwitchAfter(settings, provider)
  const hoppedPastFailure =
    Boolean(selectedId) &&
    countAutomaticSwitchOutMarkers(handled, cutId) >= Math.max(1, failedHops ?? 1) &&
    !handled.has(automaticSwitchStopMarker(cutId)) &&
    !handled.has(automaticSwitchOutMarker(cutId, selectedId!))
  if (reason === 'modelUnavailable') {
    return (!Number.isFinite(after) || after <= signedOutAt) && !hoppedPastFailure
  }
  return (
    authAt <= signedOutAt && (!Number.isFinite(after) || after <= signedOutAt) && !hoppedPastFailure
  )
}

export function onwardAdapterMethods(
  provider: OrderedAccountProvider | 'antigravity',
  settings: () => AccountSwitchSettings,
  launchAccountId?: (record: AgentSessionRecord) => string | undefined
): Pick<AutomaticSwitchAdapter, 'holdsAcquire' | 'onwardAccount' | 'isSignedOutContinueBlocked'> {
  const readSelected = (s: AccountSwitchSettings, record: AgentSessionRecord) => {
    if (provider === 'antigravity') {
      const selectedId = launchAccountId?.(record)
      const rawId = stripBusinessPrefix(selectedId)
      return {
        id: selectedId !== undefined ? normalizeAntigravityHitAccountId(selectedId) : undefined,
        authAt: (rawId ? AGY_HOST_SELECTION.updatedAt(rawId) : undefined) ?? 0
      }
    }
    const id = hostSelectionId(provider, s)
    const accounts = provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
    return {
      id,
      authAt: accounts?.find((a) => a.id === id)?.lastAuthenticatedAt ?? 0,
      count: accounts?.length ?? 0
    }
  }
  return {
    ...(provider === 'antigravity' ? { holdsAcquire: true } : {}),
    onwardAccount: (cutId, record, failedId, failedHops) => {
      const s = settings()
      const target =
        provider === 'antigravity'
          ? { id: AGY_HOST_SELECTION.target(), count: undefined }
          : readSelected(s, record)
      const stripped = provider === 'antigravity' ? stripBusinessPrefix(failedId) : failedId
      const handled = readAutomaticAccountSwitchHandledCuts(s, provider)
      const normalizedFailed =
        stripped !== undefined && handled.has(automaticSwitchOutMarker(cutId, stripped))
          ? undefined
          : stripped
      return resolveOnwardHostAccount(
        s,
        provider,
        target.id,
        cutId,
        normalizedFailed,
        target.count,
        failedHops
      )
    },
    isSignedOutContinueBlocked: (record, signedOutAt, failedId, cutId, reason, failedHops) => {
      const s = settings()
      const { id, authAt } = readSelected(s, record)
      const stripped = provider === 'antigravity' ? stripBusinessPrefix(failedId) : failedId
      const handled = readAutomaticAccountSwitchHandledCuts(s, provider)
      const normalizedFailed =
        stripped !== undefined && handled.has(automaticSwitchOutMarker(cutId, stripped))
          ? undefined
          : provider === 'antigravity' && failedId !== undefined
            ? normalizeAntigravityHitAccountId(failedId)
            : failedId
      return isSignedOutContinueBlockedOnHost(
        s,
        provider,
        id,
        authAt,
        signedOutAt,
        normalizedFailed,
        cutId,
        reason,
        failedHops
      )
    }
  }
}

export const signedOutCutFence = (
  launchedFence: number | undefined,
  limited: {
    fence?: number
    signedOut?: { fence?: number }
    modelUnavailable?: { fence?: number }
  }
): number | undefined => {
  const failureFence = limited.signedOut?.fence ?? limited.modelUnavailable?.fence
  if (failureFence === undefined || launchedFence === undefined) {
    return failureFence ?? limited.fence
  }
  if (launchedFence < failureFence) {
    // Keep launchedFence when acquire launched the fallback account before open() failed.
    return limited.fence !== undefined && launchedFence > limited.fence
      ? launchedFence
      : limited.fence
  }
  return failureFence
}

export function isSignedOutReSignInMove(
  host: Parameters<typeof isSignedOutContinueAllowed>[0],
  id: string,
  launchedFence: number | undefined,
  limited: Omit<HostUsageLimitCut, 'chain'>
): boolean {
  return (
    limited.signedOut !== undefined &&
    launchedFence !== undefined &&
    limited.signedOut.fence !== limited.fence &&
    launchedFence === limited.signedOut.fence &&
    isSignedOutContinueAllowed(host, id, { ...limited, chain: 0 })
  )
}

export function failedOnwardLaunch(
  record: Pick<AgentSessionRecord, 'launchedAccount'>,
  cut: HostUsageLimitCut
) {
  const resolved = signedOutCutFence(record.launchedAccount?.fence, cut)
  return resolved !== undefined && resolved !== cut.fence
    ? usageLimitCutLaunch(record.launchedAccount, resolved)
    : { home: null, accountId: undefined }
}

export function isSignedOutContinueAllowed(
  host: {
    store: { getRecord: (id: string) => AgentSessionRecord | null }
    usageLimitAutoContinue?: {
      automaticSwitchAdapters?: ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>
      launchAccountId?: (record: AgentSessionRecord) => string | undefined
    }
  },
  id: string,
  cut: HostUsageLimitCut
): boolean {
  const failure = readUsageLimitOnwardFailure(cut)
  if (!failure) {
    return true
  }
  const record = host.store.getRecord(id)
  if (!record) {
    return false
  }
  const failedId = failedOnwardLaunch(record, cut).accountId
  const adapter = host.usageLimitAutoContinue?.automaticSwitchAdapters?.get(record.provider)
  if (adapter?.isSignedOutContinueBlocked) {
    return !adapter.isSignedOutContinueBlocked(
      record,
      failure.at,
      failedId,
      `${id}:${usageLimitContinueIdentity(cut)}`,
      failure.reason,
      failure.hops
    )
  }
  const selectedId = host.usageLimitAutoContinue?.launchAccountId?.(record)
  return failedId === undefined || (selectedId !== undefined && selectedId !== failedId)
}
