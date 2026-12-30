import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseReleasedFrom } from '#shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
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
import { isUnnamedAgyLogin } from '../../antigravity/login/agy-login-key'
import {
  ANTIGRAVITY_AUTH_ACCOUNT_IDS,
  normalizeAntigravityHitAccountId
} from '../../antigravity/accounts/agy-usage-limit-accounts'
import {
  switchFreeIdentity,
  type HostUsageLimitCut
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueDeps } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-deps'
import { usageLimitCutLaunch } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-relaunch'
import * as codec from '../../../shared/agent-accounts/account-cooldown-codec'
import { cutMarks, renewals } from './automatic-switch-adapter'
import { hostSelectionId } from './host-account-mutation-queue'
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
  options?: { maxHops?: number; delivered?: true }
): boolean {
  const root = readHandledSwitchRoot(handled, cutId)
  if ((!root.present && !options?.delivered) || root.stopped || root.visited.has(accountId)) {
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

type SignedOutContinue = {
  settings: AutomaticAccountSwitchSettings
  provider: AutomaticAccountSwitchProvider
  selectedId: string | null | undefined
  authAt: number
  signedOutAt: number
  failedAccountId: string | undefined
  cutId: string
  cause?: AutomaticSwitchOnwardCause
}

export function isSignedOutContinueBlockedOnHost({
  settings,
  provider,
  selectedId,
  authAt,
  signedOutAt,
  failedAccountId,
  cutId,
  cause = 'signed-out'
}: SignedOutContinue): boolean {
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
    if (cause === 'model-unavailable' && (manual || !root.visited.has(failedAccountId))) {
      return true
    }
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
  const managed = (s: AccountSwitchSettings) =>
    provider === 'claude' ? s.claudeManagedAccounts : s.codexManagedAccounts
  const readSelected = (s: AccountSwitchSettings, record?: AgentSessionRecord) => {
    if (provider === 'antigravity') {
      const selectedId = record ? launchAccountId?.(record) : undefined
      const rawId = stripBusinessPrefix(selectedId)
      return {
        id: selectedId !== undefined ? normalizeAntigravityHitAccountId(selectedId) : undefined,
        authAt: (rawId ? AGY_HOST_SELECTION.updatedAt(rawId) : undefined) ?? 0
      }
    }
    const id = hostSelectionId(provider, s)
    const accounts = managed(s)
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
    hasOnwardRoot: (id) =>
      readHandledSwitchRoot(readAutomaticAccountSwitchHandledCuts(settings(), provider), id)
        .present,
    isAccountSignedOut: (id) => {
      const a = provider !== 'antigravity' ? managed(settings())?.find((e) => e.id === id) : null
      return (a?.signedOutAt ?? -Infinity) >= (a?.lastAuthenticatedAt ?? Infinity)
    },
    isSignedOutContinueBlocked: (record, signedOutAt, failedId, cutId, cause) => {
      const s = settings()
      const { id, authAt } = readSelected(s, record)
      const normalizedFailed =
        provider === 'antigravity' && failedId !== undefined
          ? normalizeAntigravityHitAccountId(failedId)
          : failedId
      return isSignedOutContinueBlockedOnHost({
        settings: s,
        provider,
        selectedId: id,
        authAt,
        signedOutAt,
        failedAccountId: normalizedFailed,
        cutId,
        cause
      })
    }
  }
}

// Switching can await account preparation past the original reset or a change of consent.
export function modelFallbackBlocked(
  cut: HostUsageLimitCut,
  auto: UsageLimitContinueDeps['host']['usageLimitAutoContinue'],
  now: () => number
): boolean {
  if (cut.signedOut?.cause !== 'model-unavailable') {
    return false
  }
  const at = now()
  return (
    !auto?.isEnabled() ||
    !auto.isAutomaticAccountSwitchingOn?.() ||
    cut.turnEndedAt === undefined ||
    codec.effectiveCutCooldownResetAt({ ...cut, turnEndedAt: cut.turnEndedAt }, at) <= at
  )
}

export function failedContinueFence(
  record: AgentSessionRecord | null,
  cut: Pick<HostUsageLimitCut, 'fence' | 'signedOut'>
): number | undefined {
  const failure = cut.signedOut
  if (failure?.cause !== 'model-unavailable') {
    return failure?.fence
  }
  if (
    record?.provider !== 'antigravity' ||
    !failure.model ||
    record.options?.model !== failure.model
  ) {
    return undefined
  }
  // The host rejects a queued continue at the release fence, after its failed launch has exited.
  const { lease, launchedAccount } = record
  const owner = lease.deathEvidence?.ownerFence
  if (
    owner === undefined ||
    cut.fence === undefined ||
    owner <= cut.fence ||
    lease.runtimeFence !== failure.fence ||
    !agentSessionLeaseReleasedFrom(lease, owner)
  ) {
    return undefined
  }
  return launchedAccount?.fence === owner &&
    launchedAccount.route === 'managed' &&
    launchedAccount.accountId &&
    !isUnnamedAgyLogin(record.provider, launchedAccount.accountId)
    ? owner
    : undefined
}

export function signedOutCutFence(
  record: AgentSessionRecord | null,
  limited: Pick<HostUsageLimitCut, 'fence' | 'signedOut'>
): number | undefined {
  if (limited.signedOut?.cause === 'model-unavailable') {
    return failedContinueFence(record, limited)
  }
  const launchedFence = record?.launchedAccount?.fence
  return limited.signedOut?.fence !== undefined &&
    launchedFence !== undefined &&
    launchedFence < limited.signedOut.fence
    ? limited.fence
    : (limited.signedOut?.fence ?? limited.fence)
}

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
  const failedId = usageLimitCutLaunch(record, failedContinueFence(record, cut)).accountId
  const adapter = host.usageLimitAutoContinue?.automaticSwitchAdapters?.get(record.provider)
  if (
    cut.signedOut.cause === 'model-unavailable' &&
    (!failedId || !adapter?.isSignedOutContinueBlocked)
  ) {
    return false
  }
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
