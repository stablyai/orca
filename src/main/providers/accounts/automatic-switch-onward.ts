import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { withTimeoutResult } from '../../../shared/concurrency/promise-timeout-fallback'
import {
  automaticAccountSwitchAfter,
  formatHandledSwitchWalkEntry,
  readAutomaticAccountSwitchHandledCuts,
  readHandledSwitchRoot,
  type AutomaticAccountSwitchProvider,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import {
  ANTIGRAVITY_AUTH_ACCOUNT_IDS,
  normalizeAntigravityHitAccountId
} from '../../antigravity/accounts/agy-usage-limit-accounts'
import {
  switchFreeIdentity,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import { cutMarks, renewals } from './automatic-switch-adapter'
import { hostSelectionId } from './host-account-mutation-queue'
import { claudeChatPin } from '../../claude-accounts/profiles/routing/claude-account-pins'
import type { AccountSwitchSettings } from './automatic-switch-reason'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchOnwardCause,
  AutomaticSwitchProvider
} from './automatic-switch-adapter'

export { formatHandledSwitchWalkEntry, readHandledSwitchRoot }

export const SWITCH_BOUNDED_TIMEOUT = Symbol('switch-bounded-timeout')
export const SWITCH_LOCAL_OP_TIMEOUT_MS = 15_000

/** Awaits `promise` up to `deadlineAt`, throwing `onTimeout` on expiry and rethrowing rejections. */
export async function boundedSwitchAwait<T>(
  promise: Promise<T>,
  deadlineAt: number,
  now: () => number,
  onTimeout: unknown = SWITCH_BOUNDED_TIMEOUT
): Promise<T> {
  const ms = deadlineAt - now()
  if (ms <= 0) {
    void promise.catch(() => {})
    throw onTimeout
  }
  const r = await withTimeoutResult(
    promise.then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e })
    ),
    ms
  )
  if (!r.ok) {
    throw onTimeout
  }
  if (!r.value.ok) {
    throw r.value.e
  }
  return r.value.v
}

export function onTimedOutSelect<T extends { activeAccountId: string | null } | undefined>(
  promise: Promise<T> | undefined,
  expectedId: string,
  onSettled: (committed: boolean, error?: unknown) => void | Promise<void>
): void {
  void promise
    ?.then(
      (v) => onSettled(v?.activeAccountId === expectedId),
      (e: unknown) => onSettled(false, e)
    )
    .catch(() => {})
}

const BUSINESS_PREFIX = `${ANTIGRAVITY_AUTH_ACCOUNT_IDS.oauthBusiness}:`

const stripBusinessPrefix = (id: string | undefined): string | undefined =>
  id?.startsWith(BUSINESS_PREFIX) ? id.slice(BUSINESS_PREFIX.length) : id

export const automaticSwitchOutMarker = (cutId: string, accountId: string): string =>
  `${cutId}:out:${accountId}`

export const automaticSwitchStopMarker = (cutId: string): string => `${cutId}:stop`

export const countAutomaticSwitchOutMarkers = (handled: ReadonlySet<string>, cutId: string) =>
  readHandledSwitchRoot(handled, cutId).visited.size

export function isOnwardSwitchCutEligible(
  handled: ReadonlySet<string>,
  cutId: string,
  accountId: string,
  accountCount?: number,
  options?: { maxHops?: number }
): boolean {
  const root = readHandledSwitchRoot(handled, cutId)
  if (!root.present || root.stopped || root.visited.has(accountId)) {
    return false
  }
  const cap = options?.maxHops ?? 3
  if (!Number.isFinite(cap)) {
    return accountCount === undefined || root.visited.size < Math.max(0, accountCount - 1)
  }
  const maxHops = accountCount === undefined ? cap : Math.min(cap, Math.max(0, accountCount - 1))
  return root.visited.size < maxHops
}

export const resolveOnwardHostAccount = (
  settings: AutomaticAccountSwitchSettings,
  provider: AutomaticAccountSwitchProvider,
  selectedId: string | null | undefined,
  cutId: string,
  failedAccountId: string | undefined,
  accountCount?: number
): string | undefined =>
  selectedId &&
  (failedAccountId === undefined || failedAccountId === selectedId) &&
  isOnwardSwitchCutEligible(
    readAutomaticAccountSwitchHandledCuts(settings, provider),
    cutId,
    selectedId,
    accountCount,
    { maxHops: provider === 'antigravity' ? Infinity : 3 }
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
  cause: AutomaticSwitchOnwardCause = 'signed-out'
): boolean {
  if (selectedId === undefined) {
    return true
  }
  if (cause !== 'signed-out') {
    if (!selectedId || failedAccountId === undefined || selectedId === failedAccountId) {
      return true
    }
    const root = readHandledSwitchRoot(
      readAutomaticAccountSwitchHandledCuts(settings, provider),
      cutId
    )
    const manual =
      (provider === 'antigravity' && selectedId.startsWith('auth:')) ||
      settings.automaticAccountSwitching !== true ||
      automaticAccountSwitchAfter(settings, provider) > signedOutAt
    return root.visited.has(selectedId) || (!manual && (!root.present || root.stopped))
  }
  if (failedAccountId !== undefined) {
    return selectedId === failedAccountId && authAt <= signedOutAt
  }
  const handled = readAutomaticAccountSwitchHandledCuts(settings, provider)
  const root = readHandledSwitchRoot(handled, cutId)
  const after = automaticAccountSwitchAfter(settings, provider)
  return (
    authAt <= signedOutAt &&
    (!Number.isFinite(after) || after <= signedOutAt) &&
    !(selectedId && root.visited.size > 0 && !root.stopped && !root.visited.has(selectedId))
  )
}

export function onwardAdapterMethods(
  provider: OrderedAccountProvider | 'antigravity',
  settings: () => AccountSwitchSettings,
  launchAccountId?: (record: AgentSessionRecord) => string | undefined
): Partial<AutomaticSwitchAdapter> {
  const readSelected = (s: AccountSwitchSettings, record?: AgentSessionRecord) => {
    if (provider === 'antigravity') {
      const selectedId = record ? launchAccountId?.(record) : undefined
      const rawId = stripBusinessPrefix(selectedId)
      return {
        id: selectedId !== undefined ? normalizeAntigravityHitAccountId(selectedId) : undefined,
        authAt: (rawId ? AGY_HOST_SELECTION.updatedAt(rawId) : undefined) ?? 0
      }
    }
    // A chat pinned to a bot's account launches on its pin, not on the host's selection.
    const id = claudeChatPin(record) ?? hostSelectionId(provider, s)
    const accounts = provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
    return {
      id,
      authAt: accounts?.find((a) => a.id === id)?.lastAuthenticatedAt ?? 0,
      count: accounts?.length ?? 0
    }
  }
  return {
    ...(provider === 'antigravity' ? { holdsAcquire: true } : {}),
    isRenewed: (id, cut, now) => {
      const stop = { ...cut, turnEndedAt: cut.turnEndedAt ?? Infinity }
      const payer = codec.hostCooldownPayer(provider, id)
      const renewed = renewals(readAutomaticAccountSwitchHandledCuts(settings(), provider))
      const marks = payer && Object.values(cutMarks(provider, payer, stop, now, renewed))
      const covered = marks?.every((m) => Object.keys(m).length === 0) === true
      return covered && codec.effectiveCutCooldownResetAt(stop, now) > now
    },
    onwardAccount: (cutId, record, failedId) => {
      const s = settings()
      const target =
        provider === 'antigravity'
          ? { id: AGY_HOST_SELECTION.target(), count: undefined }
          : readSelected(s, record)
      const normalizedFailed = provider === 'antigravity' ? stripBusinessPrefix(failedId) : failedId
      return resolveOnwardHostAccount(s, provider, target.id, cutId, normalizedFailed, target.count)
    },
    isSignedOutContinueBlocked: (record, signedOutAt, failedId, cutId, cause) => {
      const s = settings()
      const { id, authAt } = readSelected(s, record)
      if (provider === 'claude' && claudeChatPin(record) !== null) {
        // A pinned chat runs only on its pin: the host's floor and markers say nothing about it.
        return (failedId === undefined || failedId === id) && authAt <= signedOutAt
      }
      const normalizedFailed =
        provider === 'antigravity' && failedId !== undefined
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
        cause
      )
    }
  }
}

export const signedOutCutFence = (
  launchedFence: number | undefined,
  limited: { fence?: number; signedOut?: { fence?: number } }
): number | undefined =>
  limited.signedOut?.fence !== undefined &&
  launchedFence !== undefined &&
  launchedFence < limited.signedOut.fence
    ? limited.fence
    : (limited.signedOut?.fence ?? limited.fence)

export function isSignedOutReSignInMove(
  host: Parameters<typeof isSignedOutContinueAllowed>[0],
  id: string,
  launchedFence: number | undefined,
  limited: Omit<HostUsageLimitCut, 'chain'>
): boolean {
  return (
    limited.signedOut !== undefined &&
    (limited.signedOut.cause ?? 'signed-out') === 'signed-out' &&
    launchedFence !== undefined &&
    limited.signedOut.fence !== limited.fence &&
    launchedFence === limited.signedOut.fence &&
    isSignedOutContinueAllowed(host, id, { ...limited, chain: 0 })
  )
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
  if (!cut.signedOut) {
    return true
  }
  const record = host.store.getRecord(id)
  if (!record) {
    return false
  }
  const failedId = usageLimitCutLaunch(record, cut.signedOut.fence).accountId
  const adapter = host.usageLimitAutoContinue?.automaticSwitchAdapters?.get(record.provider)
  if (adapter?.isSignedOutContinueBlocked) {
    return !adapter.isSignedOutContinueBlocked(
      record,
      cut.signedOut.at,
      failedId,
      `${id}:${switchFreeIdentity(cut)}`,
      cut.signedOut.cause
    )
  }
  const selectedId = host.usageLimitAutoContinue?.launchAccountId?.(record)
  return failedId === undefined || (selectedId !== undefined && selectedId !== failedId)
}
