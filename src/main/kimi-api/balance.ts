import { createHash } from 'node:crypto'
import {
  canPollKimi,
  emptyKimiBalance as empty,
  type KimiReplaceResult,
  type KimiBalance,
  type KimiRefreshArgs,
  type KimiRefreshResult
} from '../../shared/agent-usage/kimi-api'
import type { MainHttpClient } from '../network/http-client'
import { startBalanceRequest, type PendingBalanceRequest } from './balance-request'
import { createRetryDeadlines } from './retry-deadlines'
import type { createKimiVault } from './vault'

type Vault = ReturnType<typeof createKimiVault>
const pollMs = 15 * 60_000

/** Serialize credential changes, but never block clear or replace on the network. */
export function createBalanceService(vault: Vault, client: MainHttpClient, invalidate: () => void) {
  let state = empty
  let identity: string | null = null
  let confirmedIdentity: string | null = null
  let legacyHidden = false
  let pending: PendingBalanceRequest | undefined
  const limits = createRetryDeadlines()
  let lastAttempt: number | null = null
  let failedChange: { requested: string | null } | undefined
  let queue = Promise.resolve()
  function ordered<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run)
    queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  function keyChangeError(value: KimiBalance): KimiBalance['keyChangeError'] {
    if (!failedChange) {
      return undefined
    }
    if (value.error === 'storage') {
      return 'unknown'
    }
    if (!identity) {
      return 'absent'
    }
    return identity === failedChange.requested ? 'unconfirmed' : 'different'
  }
  function publish(value: KimiBalance) {
    state = limits.apply(identity, {
      ...value,
      keyChangeError: keyChangeError(value),
      keySaveUnconfirmed: value.configured && identity !== confirmedIdentity
    })
    invalidate()
    return state
  }
  function publishPreference(value: KimiBalance) {
    if (pending?.revokedBy(value)) {
      pending.controller.abort()
      lastAttempt = pending.previousAttempt
      pending = undefined
    }
    return publish({ ...value, preferenceRevision: state.preferenceRevision + 1 })
  }
  function reset(
    next: string | null,
    automatic = false,
    hidden = state.hidden,
    pendingAutomatic: boolean | null = null
  ) {
    pending?.controller.abort()
    pending = undefined
    if (identity !== next) {
      lastAttempt = null
    }
    identity = next
    return publishPreference({
      ...empty,
      configured: next !== null,
      hidden,
      automatic,
      pendingVisibility: pendingAutomatic === null ? undefined : state.pendingVisibility,
      pendingAutomatic
    })
  }
  function storageFailed() {
    // A failed read can cancel a rejection that is already waiting in the queue.
    const pause = pending?.denied && (state.automatic || state.pendingAutomatic !== null)
    pending?.controller.abort()
    pending = undefined
    return publishPreference({
      ...empty,
      error: 'storage',
      hidden: state.hidden || identity === null || state.pendingVisibility === false,
      pendingVisibility: state.pendingVisibility,
      pendingAutomatic: pause ? false : state.pendingAutomatic
    })
  }
  async function currentKey() {
    try {
      const stored = await vault.read()
      const key = stored?.key ?? null
      const next = key ? createHash('sha256').update(key).digest('hex') : null
      const hidden = stored ? (stored.hidden ?? legacyHidden) : false
      const automatic = !hidden && !!stored?.automatic
      if (!failedChange) {
        confirmedIdentity = next
      }
      if (identity !== next || state.error === 'storage') {
        reset(next, automatic, hidden, next === identity ? state.pendingAutomatic : null)
      } else if (automatic !== state.automatic || hidden !== state.hidden) {
        publishPreference({ ...state, automatic, hidden })
      }
      return key
    } catch {
      if (state.error !== 'storage') {
        storageFailed()
      }
      return null
    }
  }
  async function savePreferences(
    key: string,
    enabled: boolean,
    snapshot = state,
    visible?: boolean
  ) {
    const hidden = visible === undefined ? state.hidden : !visible
    try {
      await vault.replace(key, enabled, hidden)
    } catch {
      // The rename may have succeeded before directory sync failed.
      publishPreference({ ...snapshot, pendingVisibility: visible, pendingAutomatic: enabled })
      await currentKey()
      return false
    }
    confirmedIdentity = identity
    if (failedChange?.requested === identity) {
      failedChange = undefined
    }
    publishPreference({
      ...snapshot,
      hidden,
      automatic: enabled,
      pendingVisibility: undefined,
      pendingAutomatic: null
    })
    return true
  }
  function refresh(...[manual, revision]: KimiRefreshArgs): Promise<KimiRefreshResult> {
    return ordered(async () => {
      const previous = identity
      const stale = manual && revision !== state.preferenceRevision
      const key = await currentKey()
      const requestedIdentity = identity
      if (
        stale ||
        (manual && previous !== requestedIdentity && (previous !== null || failedChange))
      ) {
        const snapshot = limits.apply(identity, state)
        return { result: Promise.resolve({ ...snapshot, refreshSkipped: 'stale' as const }) }
      }
      if (pending) {
        return pending
      }
      const now = Date.now()
      if (
        !key ||
        !requestedIdentity ||
        (manual === 'shared' && (state.hidden || state.updatedAt === null)) ||
        limits.active(requestedIdentity) !== null ||
        (!manual && (!canPollKimi(state) || (lastAttempt !== null && now - lastAttempt < pollMs)))
      ) {
        return { result: Promise.resolve(limits.apply(identity, state)) }
      }
      const previousAttempt = lastAttempt
      lastAttempt = now
      const request = startBalanceRequest(client, key, manual)
      const { controller } = request
      const result = request.response.then((response) => {
        // A refresh may already be queued behind a slow replacement. Block it on receipt.
        if (response.retryAt) {
          limits.record(requestedIdentity, response.retryAt)
        }
        const denied = response.error === 'unauthorized' || response.error === 'forbidden'
        if (denied && pending?.controller === controller) {
          pending.denied = true
        }
        return ordered(async () => {
          if (controller.signal.aborted) {
            if (response.retryAt && identity === requestedIdentity && state.configured) {
              return publish(state)
            }
            return { ...state, refreshSkipped: 'stale' as const }
          }
          // Detect a second process changing the file while the request was in flight.
          const current = await currentKey()
          if (controller.signal.aborted) {
            return state
          }
          pending = undefined
          if (denied) {
            const rejected = {
              ...empty,
              configured: true,
              hidden: state.hidden,
              automatic: state.automatic,
              error: response.error
            }
            if (current && (state.automatic || state.pendingAutomatic !== null)) {
              await savePreferences(current, false, rejected, state.pendingVisibility)
              return state
            }
            return publishPreference(rejected)
          }
          if (response.error) {
            return publish({ ...state, error: response.error, retryAt: response.retryAt })
          }
          return publish({ ...state, ...response, updatedAt: Date.now() })
        })
      })
      pending = { ...request, previousAttempt, result, denied: false }
      return pending
    }).then((task) => task.result)
  }
  return {
    read: (mode?: 'snapshot' | 'legacy-hidden') =>
      ordered(async () => {
        if (mode === 'legacy-hidden') {
          legacyHidden = true
        }
        if (mode !== 'snapshot') {
          await currentKey()
        }
        return state
      }),
    refresh,
    visibility: (visible: boolean, revision: number) =>
      ordered(async () => {
        const key = await currentKey()
        if (!key || revision !== state.preferenceRevision) {
          throw new Error('Visibility preference is out of date')
        }
        if (visible === !state.hidden && state.pendingVisibility === undefined) {
          return state
        }
        if (!(await savePreferences(key, false, state, visible))) {
          throw new Error('Secure storage failed')
        }
        return state
      }),
    automatic: (enabled: boolean, revision: number) =>
      ordered(async () => {
        const key = await currentKey()
        if (!key || revision !== state.preferenceRevision) {
          throw new Error('Auto-refresh preference is out of date')
        }
        if (enabled && state.hidden) {
          throw new Error('Cannot enable polling for a hidden meter')
        }
        if (enabled && (state.error === 'unauthorized' || state.error === 'forbidden')) {
          return state
        }
        if (state.automatic === enabled && state.pendingAutomatic === null) {
          return state
        }
        if (!(await savePreferences(key, enabled))) {
          throw new Error('Secure storage failed')
        }
        return state
      }),
    replace: (key: string | null, revision: number): Promise<KimiReplaceResult> =>
      ordered(async () => {
        if (key !== null && (typeof key !== 'string' || !/^[!-~]{1,4096}$/.test(key.trim()))) {
          throw new Error('Invalid API key')
        }
        // An explicit replacement may recover an unreadable vault. Preserve its hidden state.
        if (revision === state.preferenceRevision && (key === null || state.error !== 'storage')) {
          await currentKey()
        }
        if (revision !== state.preferenceRevision) {
          return { ...state, changeSkipped: 'stale' as const }
        }
        const requested = key ? createHash('sha256').update(key.trim()).digest('hex') : null
        try {
          await vault.replace(key?.trim() ?? null, false, state.hidden)
        } catch {
          // A failed directory sync can leave the new key readable. Never return the key itself.
          if (requested === confirmedIdentity) {
            confirmedIdentity = null
          }
          failedChange = { requested }
          storageFailed()
          await currentKey()
          return state
        }
        failedChange = undefined
        confirmedIdentity = requested
        return reset(requested, false, requested !== null && state.hidden)
      })
  }
}
