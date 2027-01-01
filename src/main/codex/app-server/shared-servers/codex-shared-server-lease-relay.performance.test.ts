import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAcquisitionWindow } from '../../structured/acquisition/codex-structured-acquisition-window'
import { codexAcquisitionNotificationHandler } from '../../structured/acquisition/codex-structured-acquisition-notification'
import { createCodexDispatchEchoes } from '../../structured/turns/codex-structured-dispatch-echo'
import type { CodexStructuredNotificationRetry } from '../../structured/session-lifecycle/codex-structured-notification-retry'
import type { CodexSharedLeaseHost, CodexSharedLeaseRelay } from './codex-shared-lease-host'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexThreadSpawnSourceCache } from './codex-thread-spawn-source-cache'

function makeHost(relay: CodexSharedLeaseRelay | undefined): {
  host: CodexSharedLeaseHost
  setRelay: (next: CodexSharedLeaseRelay | undefined) => void
} {
  let currentRelay = relay
  const host: CodexSharedLeaseHost = {
    pid: 4242,
    closed: false,
    connection: {
      pid: 4242,
      closed: false,
      request: async () => ({}),
      notify: () => {},
      respond: () => true,
      respondWithError: () => {},
      close: async () => true
    },
    claim: () => {},
    backlog: () => {},
    refuse: () => {},
    answer: () => true,
    hasRunningTurn: () => false,
    turnsChanged: () => {},
    releaseMayProve: async () => {},
    router: {
      heldByOther: () => false,
      heldThreads: () => new Set(),
      unclaim: () => {},
      openSettled: () => {}
    },
    abandon: async () => true,
    threadReleased: async () => {},
    watchUnanswered: () => {},
    trackTurnStart: () => {},
    noteTurnStarted: () => {},
    hasObservedTurnStart: () => false,
    completeTurn: () => {},
    release: async () => ({ writerStopped: true, workloadGone: true }),
    workloadVerdict: () => 'exited',
    afterReap: async () => {},
    get relay() {
      return currentRelay
    }
  }
  return {
    host,
    setRelay: (next) => {
      currentRelay = next
    }
  }
}

function makeHostRelay(relayId: string): CodexSharedLeaseRelay {
  return {
    relayId,
    detachForQuit: async () => {},
    leftQuietly: () => {},
    metadataReads: () => undefined,
    spawnSources: new CodexThreadSpawnSourceCache()
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('shared Codex lease relay view', () => {
  // Guards #73441 / #75477 (STA-31553): streaming deltas must not rebuild the shared lease relay view.
  it('reuses a single relay view across 1,000 streaming deltas and preserves replay classification', () => {
    const { host, setRelay } = makeHost(undefined)
    const acquisition = new CodexAcquisitionWindow()
    const recorded: { method: string; replayed: boolean | undefined }[] = []
    const notificationRetries: CodexStructuredNotificationRetry = {
      handle: (_sessionId, method, _params, _observedAt, _dispatchSeq, replayed) => {
        recorded.push({ method, replayed })
        return { accepted: true }
      },
      clear: () => {},
      readingControl: () => ({ pauseReading: () => {}, resumeReading: () => {} })
    }
    const deferred: (() => unknown)[] = []
    const onNotification = codexAcquisitionNotificationHandler({
      acquisition,
      sessionId: 'session-shared-perf',
      dispatchEchoes: createCodexDispatchEchoes(
        () => {},
        () => {}
      ),
      primaryThreadId: () => 'thread-1',
      notificationRetries,
      deliver: (_acq, _sessionId, event) => {
        deferred.push(event)
      },
      now: () => 1_700_000_000_000
    })

    const lease = new CodexSharedServerLease(host, { onNotification }, 'session-shared-perf')
    acquisition.connection = lease

    expect(lease.relay).toBeUndefined()

    setRelay(makeHostRelay('relay-shared-1'))
    const nonKeepable = new CodexSharedServerLease(host, {}, 'session-bot', {}, null, false)
    expect(nonKeepable.relay).toBeUndefined()

    const seenViews = new Set<object>()
    const originalRelay = Object.getOwnPropertyDescriptor(
      CodexSharedServerLease.prototype,
      'relay'
    )!.get!
    vi.spyOn(lease, 'relay', 'get').mockImplementation(() => {
      const view = originalRelay.call(lease)
      if (view) {
        seenViews.add(view)
      }
      return view
    })

    const initialRelay = lease.relay
    expect(initialRelay?.relayId).toBe('relay-shared-1')
    expect(seenViews.size).toBe(1)

    const deltaMethods = [
      'item/agentMessage/delta',
      'item/reasoning/textDelta',
      'item/commandExecution/outputDelta'
    ] as const
    for (let i = 0; i < 1_000; i += 1) {
      lease.deliver({
        kind: 'notification',
        method: deltaMethods[i % deltaMethods.length]!,
        params: { threadId: 'thread-1', delta: 'x' }
      })
    }

    // Buffer both frames so replay classification is verified after dispatch returns.
    lease.deliver({
      kind: 'notification',
      method: 'error',
      params: { threadId: 'thread-1', error: { message: 'old auth error' } },
      replayed: true
    })
    lease.deliver({
      kind: 'notification',
      method: 'error',
      params: { threadId: 'thread-1', error: { message: 'live auth error' } }
    })

    expect(seenViews.size).toBe(1)
    expect(lease.relay).toBe(initialRelay)

    for (const run of deferred) {
      run()
    }
    expect(recorded).toHaveLength(1_002)
    expect(recorded.slice(0, 1_000).every((entry) => entry.replayed === false)).toBe(true)
    expect(recorded[1_000]).toEqual({ method: 'error', replayed: true })
    expect(recorded[1_001]).toEqual({ method: 'error', replayed: false })

    lease.endQuietly()
    nonKeepable.endQuietly()
  })
})
