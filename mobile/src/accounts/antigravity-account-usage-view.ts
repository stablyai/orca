import { hasWindowsOrPrepaidBalance } from '../../../src/shared/agent-usage/display/usage-provider-windows'
import {
  ProviderRateLimitsSchema,
  type AccountsSnapshot,
  type ProviderRateLimits
} from './accounts-snapshot'
import {
  antigravityCliLogin,
  type AntigravityCliLogin,
  antigravityCliLoginUsage
} from '../../../src/shared/agent-accounts/antigravity/antigravity-cli-login'
import type { AntigravityAccountState } from './provider-account-operations'

export type PendingAntigravityMobileSwitch = {
  targetId: string | null
  priorStreamActiveId: string | null
}

export type AntigravityAccountRowUsage =
  | { kind: 'none' }
  | { kind: 'fetching' }
  | { kind: 'live'; limits: ProviderRateLimits }
  | { kind: 'cached'; limits: ProviderRateLimits }

export type AntigravityAccountRowView = {
  id: string
  email: string | null
  displayName?: string
  active: boolean
  current: boolean
  note: 'launchesUse' | 'loginNow' | null
  usage: AntigravityAccountRowUsage
}

export type AntigravityAccountSectionView = {
  rows: AntigravityAccountRowView[]
  /** The computer's own login, where the host lets it be chosen apart from the saved accounts. */
  cliLogin: { active: boolean; usage: AntigravityAccountRowUsage } | null
  /** True when the active Antigravity row renders liveUsage, so Other agents omits the duplicate row. */
  showsLiveInSection: boolean
  /** True when agy's native login drifted away from the saved selection (suppressed on external switch). */
  changed: boolean
  /** Streamed host active account id when the host target has a verifiable Antigravity roster. */
  streamActiveId: string | null
  /** Non-null when the stream names an active host account missing from the cached list. */
  missingActiveAccountId: string | null
}

/** What each saved row says, as desktop Settings words it. */
function antigravityRowNotes(state: AntigravityAccountState) {
  // Until the host reads agy's login it can't tell which account holds it, so nothing changed yet.
  const unread = state.currentAccount?.unread === true
  const moved =
    !unread &&
    !state.signedOutAccountIds &&
    state.selectedAccountId !== null &&
    state.activeAccountId !== state.selectedAccountId
  // A running agy on another saved account wrote its login back; the next launch restores the selection.
  const launchesUse =
    moved &&
    state.restoresSelectionAtLaunch === true &&
    state.activeAccountId !== null &&
    state.accounts.some((account) => account.id === state.selectedAccountId)
      ? state.selectedAccountId
      : null
  // Desktop warns only where agy is signed out or on a login Orca hasn't saved.
  const changed = moved && (!state.currentAccount || state.activeAccountId === null)
  return { launchesUse, changed }
}

function cliLoginView(
  listed: AntigravityCliLogin | null,
  active: boolean,
  live: ProviderRateLimits | null,
  lastRead: ProviderRateLimits | null | undefined,
  saved: ReadonlyMap<string, ProviderRateLimits>
): AntigravityAccountSectionView['cliLogin'] {
  if (!listed) {
    return null
  }
  const limits = antigravityCliLoginUsage({ ...listed, active }, live, lastRead, (id) =>
    saved.get(id)
  )
  if (!limits) {
    return { active, usage: { kind: 'none' } }
  }
  if (!active) {
    return { active, usage: { kind: 'cached', limits } }
  }
  const pending = limits.status === 'fetching' && !hasWindowsOrPrepaidBalance(limits)
  return { active, usage: pending ? { kind: 'fetching' } : { kind: 'live', limits } }
}

/** Reconcile saved host Antigravity accounts with live streamed usage and attribution evidence. */
export function resolveAntigravityAccountView({
  listedState: listed,
  snapshot,
  pendingSwitch
}: {
  listedState: AntigravityAccountState | null
  snapshot: AccountsSnapshot
  pendingSwitch: PendingAntigravityMobileSwitch | null
}): AntigravityAccountSectionView {
  // Where the computer's login is a choice of its own, the selection says which one is in use.
  const listedState = listed?.signedOutAccountIds
    ? { ...listed, activeAccountId: listed.selectedAccountId }
    : listed
  // Mobile manages only host Antigravity accounts; never show WSL usage under a host row.
  const isHostTarget = snapshot.rateLimits.antigravityTarget.runtime === 'host'
  const parsedLive = ProviderRateLimitsSchema.safeParse(snapshot.rateLimits['antigravity'])
  const liveUsage =
    isHostTarget && parsedLive.success && parsedLive.data.provider === 'antigravity'
      ? parsedLive.data
      : null
  const unverifiableOwner = liveUsage?.usageMetadata?.unverifiableOwner === true
  const streamAccounts =
    isHostTarget && !unverifiableOwner ? (snapshot.rateLimits.antigravityAccounts ?? []) : []
  const streamActiveId = streamAccounts.find((account) => account.active)?.accountId ?? null
  const streamSelectedId = streamAccounts.find((account) => account.selected)?.accountId ?? null

  const listedCli = antigravityCliLogin(listedState)
  if (!listedState || (listedState.accounts.length === 0 && !listedCli)) {
    return {
      rows: [],
      cliLogin: null,
      showsLiveInSection: false,
      changed: false,
      streamActiveId,
      missingActiveAccountId: listedState ? streamActiveId : null
    }
  }

  const awaitingMobileSwitch =
    pendingSwitch !== null &&
    streamActiveId === pendingSwitch.priorStreamActiveId &&
    streamActiveId !== pendingSwitch.targetId
  const externalSwitch =
    streamAccounts.length > 0 &&
    !awaitingMobileSwitch &&
    streamActiveId !== listedState.activeAccountId
  const activeAccountId = externalSwitch ? streamActiveId : listedState.activeAccountId
  const selectedAccountId = externalSwitch ? streamSelectedId : listedState.selectedAccountId
  const activeRowExists =
    activeAccountId !== null &&
    listedState.accounts.some((account) => account.id === activeAccountId)
  const missingActiveAccountId =
    externalSwitch && streamActiveId !== null && !activeRowExists ? streamActiveId : null

  const accountStamp = liveUsage?.usageMetadata?.account
  const liveMatchesActiveRow =
    liveUsage !== null &&
    !unverifiableOwner &&
    activeRowExists &&
    (accountStamp === undefined || accountStamp.id === activeAccountId)
  const liveHasRenderableReading =
    liveUsage !== null && (hasWindowsOrPrepaidBalance(liveUsage) || liveUsage.status === 'error')

  const streamById = new Map(streamAccounts.map((account) => [account.accountId, account]))
  const cachedById = new Map<string, ProviderRateLimits>()
  for (const account of streamAccounts) {
    if (
      account.rateLimits &&
      account.rateLimits.provider === 'antigravity' &&
      hasWindowsOrPrepaidBalance(account.rateLimits)
    ) {
      cachedById.set(account.accountId, account.rateLimits)
    }
  }

  const notes = externalSwitch
    ? { launchesUse: null, changed: false }
    : antigravityRowNotes(listedState)

  const signedOut = new Set(listedState.signedOutAccountIds)
  const rows: AntigravityAccountRowView[] = listedState.accounts.map((account) => {
    const active = activeAccountId === account.id
    // agy on a saved login other than the selection can still be picked, which selects it.
    const current =
      active &&
      (selectedAccountId === null || selectedAccountId === account.id) &&
      // Choosing it again can repair it.
      !signedOut.has(account.id)
    const cached = cachedById.get(account.id) ?? null
    const streamed = streamById.get(account.id)
    const displayName = streamed ? streamed.displayName : account.displayName
    let usage: AntigravityAccountRowUsage = cached
      ? { kind: 'cached', limits: cached }
      : { kind: 'none' }
    if (active && liveMatchesActiveRow && liveUsage) {
      if (liveHasRenderableReading) {
        usage = { kind: 'live', limits: liveUsage }
      } else if (liveUsage.status === 'fetching') {
        usage = { kind: 'fetching' }
      }
    }
    const note =
      account.id === notes.launchesUse
        ? 'launchesUse'
        : notes.launchesUse && active
          ? 'loginNow'
          : null
    return {
      id: account.id,
      email: account.email,
      ...(displayName ? { displayName } : {}),
      active,
      current,
      note,
      usage
    }
  })

  const cliLogin = cliLoginView(
    listedCli,
    activeAccountId === null,
    liveUsage,
    snapshot.rateLimits.antigravityCliLogin,
    cachedById
  )
  const showsLiveInSection =
    cliLogin?.active === true || (liveMatchesActiveRow && liveHasRenderableReading)

  return {
    rows,
    cliLogin,
    showsLiveInSection,
    changed: notes.changed,
    streamActiveId,
    missingActiveAccountId
  }
}
