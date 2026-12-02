import { afterEach, expect, it, vi } from 'vitest'
import { RESTORED_MAIL_BATCH, RestoredMailRedrive } from './restored-mail-redrive'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.doUnmock('../../../../native-chat/agent-session-wire/host/structured-agent-session-registry')
  vi.resetModules()
})

it('contains synchronous target-probe and host-store throws across ticks without stranding or leaking handles', async () => {
  const registryPath =
    '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
  vi.resetModules()
  vi.doMock(registryPath, () => ({
    getStructuredAgentSessionHost: () => ({
      agentRunning: (sessionId: string) => {
        if (sessionId === 'session:agent-throws') {
          throw new Error('unexpected host running check failure')
        }
        return sessionId !== 'session:store-throws' && sessionId !== 'session:recheck-throws'
      },
      reads: {
        agentStarting: () => false
      },
      deps: {
        store: {
          getRecord: (sessionId: string) => {
            if (sessionId === 'session:store-throws') {
              throw new Error('corrupt session lease record')
            }
            if (sessionId === 'session:recheck-throws') {
              return {
                lease: {
                  ownerProcess: 1234,
                  claimStatus: 'live',
                  unreconciled: true,
                  handoffStage: null
                }
              }
            }
            return undefined
          }
        }
      }
    })
  }))

  const { createRuntimeRestoredMailRedrive } = await import('./restored-mail-redrive')
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {
    const err = Object.assign(new Error('broken stderr'), { code: 'EPIPE' })
    throw err
  })

  let failResolve = true
  let recheckProbes = 0
  const delivered: string[] = []
  const redrive = createRuntimeRestoredMailRedrive({
    hasDb: () => true,
    closedForQuit: () => false,
    resolveTarget: (handle) => {
      if (handle === 'dispatch:resolve-throws' && failResolve) {
        throw new Error('SQLITE_BUSY: database is locked')
      }
      if (handle === 'dispatch:recheck-throws') {
        recheckProbes++
        if (recheckProbes >= 2) {
          throw new Error('SQLITE_IOERR: disk I/O error')
        }
        return { sessionId: 'session:recheck-throws' }
      }
      if (handle === 'dispatch:agent-throws') {
        return { sessionId: 'session:agent-throws' }
      }
      if (handle === 'dispatch:store-throws') {
        return { sessionId: 'session:store-throws' }
      }
      return { sessionId: `session:${handle}` }
    },
    deliver: (handle) => {
      delivered.push(handle)
    },
    now: () => Date.now()
  })

  // Interleave isolated probe faults across multiple ticks so healthy handles must continue draining.
  const healthy = Array.from(
    { length: RESTORED_MAIL_BATCH + 2 },
    (_, index) => `dispatch:ok-${index}`
  )
  redrive.start([
    'dispatch:resolve-throws',
    healthy[0],
    'dispatch:agent-throws',
    healthy[1],
    'dispatch:store-throws',
    'dispatch:recheck-throws',
    ...healthy.slice(2)
  ])

  for (let step = 0; step < 50 && vi.getTimerCount() > 0; step++) {
    vi.advanceTimersToNextTimer()
  }

  expect(delivered).toEqual(healthy)
  expect(redrive.pending).toBe(0)
  expect(redrive.active).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // Dropped throwing handles must not stay leaked in the queued dedupe set.
  failResolve = false
  redrive.start(['dispatch:resolve-throws'])
  vi.advanceTimersToNextTimer()
  expect(delivered).toEqual([...healthy, 'dispatch:resolve-throws'])
  expect(redrive.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('contains throwing stopped/now callbacks, ignores re-entrant stop requeue, and arms no stale timer after sync delivery', () => {
  vi.useFakeTimers()

  // 1. Throwing stopped() inside a tick fails closed and clears pending work without throwing,
  //    even if the fault is transient on the post-probe stop check.
  let throwStopped = false
  const deliveredOnStopThrow: string[] = []
  const stopping = new RestoredMailRedrive({
    agent: () => 'running',
    deliver: (handle) => {
      deliveredOnStopThrow.push(handle)
    },
    stopped: () => {
      if (throwStopped) {
        throw new Error('runtime torn down')
      }
      return false
    },
    now: () => Date.now()
  })
  stopping.start(['dispatch:a', 'dispatch:b'])
  throwStopped = true
  vi.advanceTimersToNextTimer()
  expect(deliveredOnStopThrow).toEqual([])
  expect(stopping.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  let throwStoppedOnceAfterProbe = false
  const transientStopDelivered: string[] = []
  const transientStop = new RestoredMailRedrive({
    agent: () => {
      throwStoppedOnceAfterProbe = true
      return 'running'
    },
    deliver: (handle) => {
      transientStopDelivered.push(handle)
    },
    stopped: () => {
      if (throwStoppedOnceAfterProbe) {
        throwStoppedOnceAfterProbe = false
        throw new Error('transient stop-check fault')
      }
      return false
    },
    now: () => Date.now()
  })
  transientStop.start(['dispatch:transient-stop'])
  vi.advanceTimersToNextTimer()
  expect(transientStopDelivered).toEqual([])
  expect(transientStop.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // 2. Throwing now() inside a tick falls back to Date.now() and still delivers.
  let throwNow = false
  const deliveredOnNowThrow: string[] = []
  const clockFault = new RestoredMailRedrive({
    agent: () => 'running',
    deliver: (handle) => {
      deliveredOnNowThrow.push(handle)
    },
    stopped: () => false,
    now: () => {
      if (throwNow) {
        throw new Error('clock unavailable')
      }
      return Date.now()
    }
  })
  clockFault.start(['dispatch:clock'])
  throwNow = true
  vi.advanceTimersToNextTimer()
  expect(deliveredOnNowThrow).toEqual(['dispatch:clock'])
  expect(clockFault.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // 3. Re-entrant stop() during an unknown probe must not re-enqueue into the next stage,
  //    and stop() followed by a throw must not carry error-streak state into a later start().
  const restartedDelivered: string[] = []
  const reentrant = new RestoredMailRedrive({
    agent: (handle) => {
      if (handle === 'dispatch:reentrant-unknown') {
        reentrant.stop()
        return 'unknown'
      }
      if (handle === 'dispatch:stop-then-throw') {
        reentrant.stop()
        throw new Error('stopped mid-probe')
      }
      if (handle === 'dispatch:bad-a' || handle === 'dispatch:bad-b') {
        throw new Error('subsequent isolated fault')
      }
      return 'running'
    },
    deliver: (handle) => {
      restartedDelivered.push(handle)
    },
    stopped: () => false,
    now: () => Date.now()
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  reentrant.start(['dispatch:reentrant-unknown'])
  vi.advanceTimersToNextTimer()
  expect(reentrant.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  reentrant.start(['dispatch:stop-then-throw'])
  vi.advanceTimersToNextTimer()
  expect(reentrant.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  reentrant.start(['dispatch:bad-a', 'dispatch:bad-b', 'dispatch:healthy'])
  for (let step = 0; step < 10 && vi.getTimerCount() > 0; step++) {
    vi.advanceTimersToNextTimer()
  }
  expect(restartedDelivered).toEqual(['dispatch:healthy'])
  expect(reentrant.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // 4. Synchronous deliveries that drain the queue in one tick must leave zero stale timers.
  const synced: string[] = []
  const syncRedrive = new RestoredMailRedrive({
    agent: () => 'running',
    deliver: (handle) => {
      synced.push(handle)
    },
    stopped: () => false,
    now: () => Date.now()
  })
  syncRedrive.start(['dispatch:s1', 'dispatch:s2'])
  vi.advanceTimersToNextTimer()
  expect(synced).toEqual(['dispatch:s1', 'dispatch:s2'])
  expect(syncRedrive.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels queued handles cleanly, clears timers when empty, and ignores stale or re-entrantly cancelled entries', () => {
  vi.useFakeTimers()
  const probed: string[] = []
  const delivered: string[] = []
  const redrive = new RestoredMailRedrive({
    agent: (handle) => {
      probed.push(handle)
      if (handle === 'dispatch:reentrant-cancel') {
        redrive.cancel(handle)
        return 'running'
      }
      return 'running'
    },
    deliver: (handle) => {
      delivered.push(handle)
    },
    stopped: () => false,
    now: () => Date.now()
  })

  // Cancelling the only queued handle clears pending work and timer immediately.
  redrive.start(['dispatch:only'])
  expect(redrive.pending).toBe(1)
  expect(vi.getTimerCount()).toBe(1)
  redrive.cancel('dispatch:only')
  expect(redrive.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // Cancelling then re-starting the same handle must not fire early from its stale entry or twice.
  redrive.start(['dispatch:keep', 'dispatch:requeued'])
  vi.advanceTimersByTime(1_000)
  redrive.cancel('dispatch:requeued')
  redrive.start(['dispatch:requeued'])
  vi.advanceTimersByTime(1_000)
  expect(delivered).toEqual(['dispatch:keep'])
  vi.advanceTimersByTime(1_000)
  expect(delivered).toEqual(['dispatch:keep', 'dispatch:requeued'])
  expect(redrive.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)

  // Re-entrant cancel() inside agent() must not launch or leave pending state.
  redrive.start(['dispatch:reentrant-cancel'])
  vi.advanceTimersToNextTimer()
  expect(probed).toContain('dispatch:reentrant-cancel')
  expect(delivered).toEqual(['dispatch:keep', 'dispatch:requeued'])
  expect(redrive.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
