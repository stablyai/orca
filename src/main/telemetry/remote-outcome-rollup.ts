import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type { RuntimeHostStatusSnapshot as Snap } from '#shared/remote-runtime/host-status/runtime-host-status'
import type { OrcadManagedDeployResult } from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  classifyManagedUpdateDeferral,
  REMOTE_OUTCOME_COUNTER_KEYS,
  REMOTE_OUTCOME_MAX_DAILY_COUNT as MAX_COUNT,
  type RemoteOutcomeCounterKey as Key,
  type RemoteOutcomeHostCounterKey as HostKey
} from '#shared/telemetry/schemas/telemetry-remote-outcomes-event-schemas'
import type { Store } from '../persistence/loading-store/store'
import { isBeforeSharingResumed, resolveConsent } from './consent'
import { validate } from './validator'

type Emit = (name: 'remote_outcomes_daily', row: EventProps<'remote_outcomes_daily'>) => boolean
const KEY_SET: ReadonlySet<string> = new Set(REMOTE_OUTCOME_COUNTER_KEYS)
const BLOCKED = new Map<string, HostKey>([
  ['access-revoked', 'host_access_revoked'],
  ['server-replaced', 'host_server_replaced'],
  ['incompatible', 'host_incompatible']
])
const utcDay = (now: number) => Math.floor(now / 86_400_000)
let bound: { store: Store; getId: () => string | null; emit: Emit } | null = null
let active: { day: number; counts: Record<string, number> } | undefined
export const clearRemoteOutcomes = () => void (active = undefined)
const expiries: Record<'item' | 'other', number[]> = { item: [], other: [] }
export const resetRemoteOutcomeRoom = () => void (expiries.item.length = expiries.other.length = 0)
export function bindRemoteOutcomeSession(store: Store, getId: () => string | null, emit: Emit) {
  clearRemoteOutcomes()
  resetRemoteOutcomeRoom()
  bound = { store, getId, emit }
}
const inCohort = (id: string | null) => id?.startsWith('0') === true

export function flushRemoteOutcomes(shutdown = false) {
  try {
    const saved = active
    if (!saved || (!shutdown && saved.day === utcDay(Date.now()))) {
      return
    }
    clearRemoteOutcomes()
    const day = new Date(saved.day * 86_400_000).toISOString().slice(0, 10)
    const telemetry = bound?.store.getSettings().telemetry
    const resumed = telemetry?.sharingResumedDay
    if (resumed !== undefined && new Date(resumed).toISOString().slice(0, 10) !== resumed) {
      return
    }
    if (!isBeforeSharingResumed(telemetry, day)) {
      bound?.emit('remote_outcomes_daily', { usage_day: day, ...saved.counts })
    }
  } catch {}
}

export function observeRemoteOutcome(
  id: string,
  props: Readonly<Record<string, unknown>>,
  enabled: () => boolean
): boolean {
  const key = props && typeof props === 'object' && 'key' in props ? props.key : null
  const bucket = typeof key === 'string' && key.startsWith('bot_item_show_') ? 'item' : 'other'
  const taken = expiries[bucket]
  if (!inCohort(id) || performance.now() < (taken.at(-30) ?? 0)) {
    return false
  }
  expiries[bucket] = [...taken.slice(-29), performance.now() + 60_000]
  const result = enabled() && validate('remote_outcome_observed', props)
  return Boolean(result && result.ok && rollUpRemoteOutcome(result.props))
}

function rollUpRemoteOutcome(input: unknown) {
  const key = typeof input === 'object' && input && 'key' in input ? input.key : input
  if (typeof key !== 'string' || !KEY_SET.has(key)) {
    return false
  }
  flushRemoteOutcomes()
  active ??= { day: utcDay(Date.now()), counts: {} }
  const count = active.counts[key] ?? 0
  active.counts[key] = Math.min(MAX_COUNT, count + 1)
  return count < MAX_COUNT
}

export function recordRemoteOutcome(key: Key): boolean {
  return Boolean(
    bound &&
    inCohort(bound.getId()) &&
    resolveConsent(bound.store.getSettings()).effective === 'enabled' &&
    rollUpRemoteOutcome(key)
  )
}

export function observeManagedUpdatePromise<T extends OrcadManagedDeployResult>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  emit: (p: EventProps<'remote_server_update_result'>) => void
): Promise<T> {
  return promise.then(
    (r) => {
      const def = r.outcome === 'deferred'
      const result = def ? 'deferred' : r.outcome === 'already-current' ? 'current' : 'ok'
      const reason = def ? classifyManagedUpdateDeferral(r.code) : 'none'
      try {
        emit({ source: 'ssh_managed', result, reason })
      } catch {}
      return r
    },
    (e: unknown) => {
      try {
        if (!signal?.aborted && !(e instanceof Error && e.name === 'AbortError')) {
          emit({ source: 'ssh_managed', result: 'failed', reason: 'managed_update_failed' })
        }
      } catch {}
      throw e
    }
  )
}

export function createHostRecoveryTracker(record: (key: HostKey) => void = recordRemoteOutcome) {
  let ready = false,
    lastT: Snap['transport'] = 'unknown',
    pending: { at: number; dropped: boolean } | null = null
  const settle = (key: HostKey | undefined, nextReady: boolean) =>
    void ((pending = null), (ready = nextReady), key && record(key))
  return (s: Snap) => {
    const lost = lastT === 'ready' && s.transport !== 'ready'
    lastT = s.transport
    if (s.retired) {
      return settle(undefined, false)
    }
    if (!pending) {
      if (lost && ready) {
        pending = { at: s.checkedAt, dropped: s.verification !== 'verified' }
      } else if (s.verification === 'verified' && s.transport === 'ready') {
        settle(undefined, true)
      } else if (s.verification === 'blocked') {
        ready = false
      }
      return
    }
    const v = s.verification
    if (v === 'blocked') {
      settle(BLOCKED.get(s.blockedReason ?? ''), false)
    } else if (v === 'verified' && (s.checkedAt > pending.at || pending.dropped)) {
      settle('host_ok', s.transport === 'ready')
    } else if (v === 'unavailable' && s.checkedAt > pending.at) {
      const key = s.transport === 'ready' ? 'host_status_unavailable' : 'host_transport_down'
      settle(key, false)
    } else {
      pending.dropped = true
    }
  }
}
