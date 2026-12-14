import { describe, expect, it } from 'vitest'
import type { FederationServerLease } from '../../../../../shared/orchestration/federation/federation-lease-contract'
import type { StoredDispatchLease } from '../../db/federation/federation-lease-store'
import {
  stepDispatchLease,
  stepServerLease,
  type ServerStepInput
} from './federation-lease-transitions'

const T0 = Date.parse('2026-11-30T10:00:00Z')
const SUSPECT_MS = 45_000

function input(patch: Partial<ServerStepInput>): ServerStepInput {
  return {
    environmentId: 'env-1',
    environmentName: 'worker-0',
    outcome: { kind: 'unreachable' },
    evidence: null,
    now: T0,
    watchedSince: T0,
    suspectAfterMs: SUSPECT_MS,
    ...patch
  }
}

const answered = (hostIncarnation: string) =>
  ({
    kind: 'answered',
    runtimeId: `rt-${hostIncarnation}`,
    hostIncarnation,
    peerFingerprint: 'fp-1'
  }) as const

function liveServer(): FederationServerLease {
  return stepServerLease(null, input({ outcome: answered('boot-a') })).lease
}

function dispatch(patch: Partial<StoredDispatchLease> = {}): StoredDispatchLease {
  return {
    dispatchId: 'd-1',
    environmentId: 'env-1',
    kind: 'remote_owned',
    state: 'live',
    runtimeId: 'rt-boot-a',
    hostIncarnation: 'boot-a',
    lastSeenAt: new Date(T0).toISOString(),
    changedAt: new Date(T0).toISOString(),
    reason: null,
    resolution: null,
    evidence: null,
    ...patch
  }
}

describe('federation lease transitions', () => {
  it('never turns silence into lost without evidence that the server is gone', () => {
    let lease = liveServer()
    // An hour of a network cut, probed every 10 s, with a provider that cannot see the server.
    for (let at = T0; at <= T0 + 3_600_000; at += 10_000) {
      const evidence = { verdict: 'present' as const, observedAt: new Date(at).toISOString() }
      lease = stepServerLease(lease, input({ now: at, evidence })).lease
      expect(lease.state).not.toBe('lost')
    }
    expect(lease.state).toBe('suspect')
    const gone = { verdict: 'gone' as const, observedAt: new Date(T0).toISOString() }
    const lost = stepServerLease(lease, input({ now: T0 + 3_610_000, evidence: gone }))
    expect(lost.lease.state).toBe('lost')
    expect(lost.lease.lostReason).toBe('evidence_gone')
  })

  it('does not lapse a lease from before the coordinator started watching', () => {
    const stale = { ...liveServer(), lastSeenAt: new Date(T0 - 86_400_000).toISOString() }
    const step = stepServerLease(stale, input({ now: T0 + 1_000, watchedSince: T0 }))
    expect(step.lease.state).toBe('live')
  })

  it('reports a dispatch restarted when its host incarnation changes, not when Orca restarts', () => {
    const server = liveServer()
    const orcaRestart = stepServerLease(
      server,
      input({ outcome: { ...answered('boot-a'), runtimeId: 'rt-2' } })
    )
    expect(stepDispatchLease(dispatch(), orcaRestart, T0).lease.state).toBe('live')
    const podRestart = stepServerLease(server, input({ outcome: answered('boot-b') }))
    const step = stepDispatchLease(dispatch(), podRestart, T0)
    expect(step.lease.state).toBe('restarted')
    expect(step.event).toBe('dispatch_restarted')
  })

  it('keeps a pool worker lost after its pod is recreated on the same volume', () => {
    const server = liveServer()
    const runtimeRestart = stepServerLease(
      server,
      input({ outcome: { ...answered('boot-a'), runtimeId: 'rt-2' } })
    )
    expect(
      stepDispatchLease(dispatch(), runtimeRestart, T0, true, undefined, true).lease.state
    ).toBe('live')
    const wakeHolds = [{ dispatchId: 'd-1', wokeAt: '2026-11-30T10:00:00Z' }]
    const samePodWithHold = stepServerLease(
      server,
      input({ outcome: { ...answered('boot-a'), runtimeId: 'rt-2', wakeHolds } })
    )
    expect(samePodWithHold.events.map((event) => event.kind)).toContain('server_woke')
    expect(
      stepDispatchLease(dispatch(), samePodWithHold, T0, true, undefined, true).lease.state
    ).toBe('live')

    const outcome = { ...answered('boot-b'), wakeHolds }
    const returning = stepServerLease(server, input({ outcome }))
    const step = stepDispatchLease(dispatch(), returning, T0, true, undefined, true)
    expect(step.lease.state).toBe('lost')
    expect(step.lease.reason).toBe('pool_pod_recreated')
    expect(step.event).toBe('dispatch_lost')

    const renewed = stepServerLease(returning.lease, input({ outcome }))
    const next = stepDispatchLease(step.lease, renewed, T0 + 1_000, true, undefined, true)
    expect(next.lease.state).toBe('lost')
    expect(next.event).toBeNull()
  })

  it('judges a server loss by when the dispatch was made, not when its lease row was written', () => {
    // A ci-pool pod deleted at 10:00:00.500; the monitor writes the lease row for its work later.
    const lost = stepServerLease(
      liveServer(),
      input({ now: T0 + 500, outcome: { kind: 'lost', reason: 'evidence_gone' } })
    )
    const lateRow = dispatch({ changedAt: '2026-11-30T10:00:30.000Z' })
    expect(stepDispatchLease(lateRow, lost, T0 + 30_000, true, '2026-11-30 09:59:58').event).toBe(
      'dispatch_lost'
    )
    // Made after the loss (or within its second, which SQLite cannot tell apart): never lost.
    for (const createdAt of ['2026-11-30 10:00:00', '2026-11-30 10:00:05']) {
      const step = stepDispatchLease(lateRow, lost, T0 + 30_000, true, createdAt)
      expect(step.lease.state).not.toBe('lost')
      expect(step.event).toBeNull()
    }
  })

  it('raises lost once, never for a resolved lease, and a replaced one answering is a zombie', () => {
    const lost = stepServerLease(
      liveServer(),
      input({ outcome: { kind: 'lost', reason: 'user_confirmed' } })
    )
    const first = stepDispatchLease(dispatch(), lost, T0)
    expect(first.event).toBe('dispatch_lost')
    expect(stepDispatchLease(first.lease, lost, T0).event).toBeNull()
    // Work started on the server after the loss was decided does not inherit it.
    const later = dispatch({ changedAt: new Date(T0 + 5_000).toISOString() })
    expect(stepDispatchLease(later, lost, T0 + 10_000).event).toBeNull()
    // Until the user confirms the loss again: that decision covers it.
    const confirmed = stepServerLease(
      lost.lease,
      input({ now: T0 + 20_000, outcome: { kind: 'lost', reason: 'user_confirmed' } })
    )
    expect(stepDispatchLease(later, confirmed, T0 + 20_000).event).toBe('dispatch_lost')
    const moving = dispatch({ resolution: { kind: 'moving', operationId: 'op-1', at: '' } })
    expect(stepDispatchLease(moving, lost, T0).event).toBeNull()

    const back = stepServerLease(lost.lease, input({ outcome: answered('boot-a') }))
    expect(stepDispatchLease(first.lease, back, T0).event).toBe('dispatch_recovered')
    const replaced = {
      ...first.lease,
      resolution: { kind: 'replaced' as const, replacementDispatchId: 'd-2', at: '' }
    }
    // The same pod recreated on its volume answers as a new host: restarted, not recovered.
    const recreated = stepServerLease(lost.lease, input({ outcome: answered('boot-b') }))
    expect(stepDispatchLease(first.lease, recreated, T0).event).toBe('dispatch_restarted')
    const zombie = stepDispatchLease(replaced, back, T0)
    expect(zombie.event).toBe('dispatch_zombie_seen')
    expect(stepDispatchLease(zombie.lease, back, T0).event).toBeNull()
    // Still running a minute later: reported again until its host settles it.
    expect(stepDispatchLease(zombie.lease, back, T0 + 60_000).event).toBe('dispatch_zombie_seen')
  })

  it('moves nothing for a quiet laptop until its grace is over', () => {
    const laptop = { ...liveServer(), lastSeenAt: new Date(T0).toISOString() }
    const grace = { away: 'laptop_silent' as const, laptopGraceMs: 120_000 }
    const blip = stepServerLease(laptop, input({ now: T0 + 60_000, ...grace }))
    expect(blip.lease.state).toBe('suspect')
    const asleep = stepServerLease(blip.lease, input({ now: T0 + 121_000, ...grace }))
    expect(asleep.lease.state).toBe('away')
  })

  it('keeps an away host away, never suspect or lost by silence, until its away limit', () => {
    let lease = { ...liveServer(), awayExpected: true }
    const day = 86_400_000
    for (let at = T0 + 60_000; at < T0 + 6 * day; at += 3_600_000) {
      lease = stepServerLease(lease, input({ now: at, awayMaxMs: 7 * day })).lease
      expect(lease.state).toBe('away')
    }
    const aged = stepServerLease(lease, input({ now: T0 + 8 * day, awayMaxMs: 7 * day }))
    expect(aged.lease.lostReason).toBe('away_ttl')
    // Woken on a new host incarnation: its work restarted on purpose, not by a fault.
    const woke = stepServerLease(lease, input({ now: T0 + 6 * day, outcome: answered('boot-b') }))
    const step = stepDispatchLease(dispatch(), woke, T0 + 6 * day)
    expect(step.lease.reason).toBe('server_resumed')
    // Its work moved while it slept: on wake the old copy is a zombie at once.
    const moved = dispatch({
      resolution: { kind: 'replaced', replacementDispatchId: 'd-2', at: '' },
      changedAt: new Date(T0 + 6 * day).toISOString()
    })
    expect(stepDispatchLease(moved, woke, T0 + 6 * day).event).toBe('dispatch_zombie_seen')
  })
})
