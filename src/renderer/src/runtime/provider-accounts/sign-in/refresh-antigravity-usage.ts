import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { requestWslAntigravityOwnerUsage } from '../observations/wsl-antigravity-owner-usage-store'
import type { ProviderAccountsSnapshot } from '../observations/runtime-provider-accounts-client'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { readAgyListState, type RefreshAgyAccountListOptions } from './agy-account-list-store'
import { resolveConcreteAntigravityTarget } from './runtime-antigravity-accounts-client'
import { attemptedDistroForTarget } from './pinned-wsl-distros'

const HOST_TARGET_TTL_MS = 90_000
const HOST_SWITCH_RETRY_MS = 5_000
export const MAX_HOST_ANTIGRAVITY_SWITCH_RETRIES = 4

export type HostAntigravityTargetEntry = {
  reading: ProviderRateLimits | null
  accounts: AntigravityAccountUsage[]
  expiresAt: number
  /** Consecutive mid-fetch login switches; the entry stays unverified (reading null) while pending a bounded retry. */
  switchAttempts: number
}

let hostEntry: HostAntigravityTargetEntry | null = null
let hostInFlight: Promise<void> | null = null
let hostInFlightForced = false
let hostGeneration = 0
let hostSwitchAttempts = 0
const hostListeners = new Set<() => void>()

export function isHostAntigravitySwitchRetryPending(
  entry: HostAntigravityTargetEntry | null
): boolean {
  return (
    entry !== null &&
    entry.switchAttempts > 0 &&
    entry.switchAttempts <= MAX_HOST_ANTIGRAVITY_SWITCH_RETRIES
  )
}

function expireHostEntry(): void {
  if (!hostEntry) {
    return
  }
  hostEntry = null
  hostListeners.forEach((listener) => listener())
}

// A failed retry of a pending switched entry must not strand it past its expiry: drop the
// entry (and notify) so the consumer's bounded failure-retry chain can take over, while
// hostSwitchAttempts survives so a later switched result keeps doubling the backoff.
function dropPendingHostEntry(generation: number): void {
  if (generation !== hostGeneration || !isHostAntigravitySwitchRetryPending(hostEntry)) {
    return
  }
  hostEntry = null
  hostListeners.forEach((listener) => listener())
}

export function subscribeHostAntigravityTarget(listener: () => void): () => void {
  hostListeners.add(listener)
  return () => {
    hostListeners.delete(listener)
  }
}

export function readHostAntigravityTarget(): HostAntigravityTargetEntry | null {
  return hostEntry
}

/** Host-lane quota read for when the desktop's live lane is a WSL distro instead of the host. */
export function requestHostAntigravityTarget(
  force = false,
  options?: { supersedeForcedInFlight?: boolean }
): Promise<void> {
  if (!force && hostEntry && Date.now() < hostEntry.expiresAt) {
    return Promise.resolve()
  }
  if (hostInFlight) {
    // A forced refresh is not satisfied by a non-forced read that started before it (it may
    // predate an account switch): suppress that read's publication, expire any prior entry,
    // wait for it to settle, then issue a fresh forced read. Concurrent forced calls coalesce,
    // except a caller that must not accept a read started before a save (supersedeForcedInFlight).
    if (force && (!hostInFlightForced || options?.supersedeForcedInFlight)) {
      hostGeneration += 1
      expireHostEntry()
      const startFresh = (): Promise<void> => requestHostAntigravityTarget(true)
      return hostInFlight.then(startFresh, startFresh)
    }
    return hostInFlight
  }
  if (force) {
    expireHostEntry()
  }
  hostInFlightForced = force
  const generation = ++hostGeneration
  const readTarget = window.api?.rateLimits?.readAntigravityUsageForTarget
  hostInFlight = (
    readTarget ? readTarget({ runtime: 'host', wslDistro: null }, force) : Promise.resolve(null)
  )
    .then((result) => {
      if (!result) {
        if (force) {
          throw new Error('Host Antigravity target read returned no result')
        }
        dropPendingHostEntry(generation)
        return
      }
      if (generation !== hostGeneration) {
        return
      }
      if (result.switched) {
        // The login changed mid-fetch: keep the unverified reading hidden and stay
        // retryable after a short backoff instead of caching a null reading as loaded.
        hostSwitchAttempts += 1
        const wait = Math.min(
          HOST_SWITCH_RETRY_MS * 2 ** (hostSwitchAttempts - 1),
          HOST_TARGET_TTL_MS
        )
        hostEntry = {
          reading: null,
          accounts: result.accounts,
          expiresAt: Date.now() + wait,
          switchAttempts: hostSwitchAttempts
        }
      } else {
        hostSwitchAttempts = 0
        hostEntry = {
          reading: result.reading,
          accounts: result.accounts,
          expiresAt: Date.now() + HOST_TARGET_TTL_MS,
          switchAttempts: 0
        }
      }
      hostListeners.forEach((listener) => listener())
    })
    .catch((error) => {
      if (force) {
        throw error
      }
      dropPendingHostEntry(generation)
    })
    .finally(() => {
      hostInFlight = null
      hostInFlightForced = false
    })
  return hostInFlight
}

/** Forces a fresh host-target read when the desktop's live lane is a WSL distro; returns whether it handled the refresh. */
export function refreshHostAntigravityTarget(supersedeForcedInFlight = false): boolean {
  const liveTarget = useAppStore.getState().rateLimits.antigravityTarget
  if (!liveTarget || liveTarget.runtime === 'host') {
    return false
  }
  void requestHostAntigravityTarget(true, { supersedeForcedInFlight }).catch((error: unknown) => {
    console.error('Failed to refresh host Antigravity usage:', error)
  })
  return true
}

/** After AddCurrent saves a host section's unsaved login, refreshes its host entry when the live lane is WSL. */
export function refreshHostAfterAddCurrent(
  action: string,
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget
): void {
  if (action === 'AddCurrent' && owner.kind === 'local' && target.runtime === 'host') {
    // A forced read already in flight may carry pre-save (null-ID) attribution, so the
    // post-save refresh must supersede it rather than join it.
    refreshHostAntigravityTarget(true)
  }
}

/** Recovery List after a failed mutation: forces quota work only in the distro the mutation targeted. */
export function refreshAfterFailedAntigravityAction(
  refresh: (options: RefreshAgyAccountListOptions) => Promise<AntigravityAccountState | null>,
  target: AntigravityAccountTarget,
  resolvedDistro: string | null | undefined
): Promise<AntigravityAccountState | null> {
  const distro =
    target.runtime === 'wsl'
      ? target.wslDistro?.trim() || resolvedDistro?.trim() || undefined
      : undefined
  // An unpinned WSL recovery would force whichever distro the recovery List resolves.
  const forceWsl = target.runtime !== 'wsl' || distro !== undefined
  return refresh({
    fresh: true,
    quiet: true,
    ...(forceWsl ? { invalidateWslCache: true } : {}),
    ...(distro ? { invalidateWslDistro: distro } : {})
  })
}

/** Concrete mutation target plus the distro it attempts; a failed preflight propagates so a mutation never dispatches unpinned. */
export async function resolveAntigravityMutationTarget(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  fallbackDistro: string | null | undefined
): Promise<{ target: AntigravityAccountTarget; attemptedDistro: string | undefined }> {
  const mutationTarget = await resolveConcreteAntigravityTarget(owner, target)
  return {
    target: mutationTarget,
    attemptedDistro: attemptedDistroForTarget(mutationTarget, fallbackDistro)
  }
}

/** Pins a mutation to its concrete distro, recording it on attempt (cleared before the preflight, so a failure recovers unpinned). */
export async function resolvePinnedAntigravityTarget(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  attempt: { distro: string | undefined }
): Promise<AntigravityAccountTarget> {
  const fallbackDistro = attempt.distro
  attempt.distro = undefined
  const resolved = await resolveAntigravityMutationTarget(owner, target, fallbackDistro)
  attempt.distro = resolved.attemptedDistro
  return resolved.target
}

/** Recovery List after a failed mutation action; other actions need none. */
export function recoverAfterFailedAntigravityAction(
  action: string,
  refresh: (options: RefreshAgyAccountListOptions) => Promise<AntigravityAccountState | null>,
  target: AntigravityAccountTarget,
  attemptedDistro: string | undefined
): Promise<AntigravityAccountState | null> {
  return action === 'Select' ||
    action === 'Remove' ||
    action === 'AddCurrent' ||
    action === 'Reorder'
    ? refreshAfterFailedAntigravityAction(refresh, target, attemptedDistro)
    : Promise.resolve(null)
}

/** Re-reads quota for the section's own target, including the unsaved current agy login.
 *  A local WSL section forces a targeted read for its concrete distro (main may reuse the
 *  live lane only without retargeting); a host section whose live lane is WSL forces the
 *  host target read; a remote host refreshes through accounts.list. Never saves an account. */
export function refreshAntigravityUsage(
  owner: RuntimeClientTarget,
  target: AntigravityAccountTarget,
  // When provided, the distro comes only from this operation's successful list result,
  // never from a preserved snapshot that a failed list left behind.
  listedState?: AntigravityAccountState | null
): void {
  if (owner.kind === 'local') {
    if (target.runtime === 'wsl') {
      // A default-distro section resolves through the same list snapshot the WSL read uses;
      // unresolved, it must not silently refresh the global lane for the wrong distro.
      const distro =
        target.wslDistro?.trim() ||
        (listedState !== undefined
          ? listedState?.resolvedWslDistro?.trim() || ''
          : readAgyListState(owner, target)?.resolvedWslDistro?.trim() || '')
      if (!distro) {
        return
      }
      // Carry this operation's concrete distro into the targeted read even when it is
      // currently the live lane: main decides whether it may reuse the live lane
      // without retargeting, so a default change in between cannot fetch another distro.
      void requestWslAntigravityOwnerUsage(distro, true).catch(() => {})
      return
    }
    if (refreshHostAntigravityTarget()) {
      return
    }
    void appStoreActions.refreshProviderUsage('antigravity')
    return
  }
  void callRuntimeRpc<ProviderAccountsSnapshot>(
    owner,
    'accounts.list',
    { refreshUsage: true, refreshProvider: 'antigravity', displayedAccounts: ['antigravity'] },
    { timeoutMs: 30_000 }
  ).catch(() => {})
}
