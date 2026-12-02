import { describe, expect, it } from 'vitest'
import type { BrowserScreencastResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RpcBinarySender } from '../../rpc/transports/rpc-binary-sender'
import { RuntimeBrowserScreencastController } from './runtime-browser-screencast-controller'

type Deferred = {
  promise: Promise<void>
  resolve: () => void
}

function createDeferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

type FakeSession = {
  page: string
  subscriptionId: string
  stopCalled: boolean
  finishTeardown: () => void
  pushFrame: (label: string) => ReturnType<RpcBinarySender>
}

function createControllerHarness() {
  const drivers = new Map<string, RuntimeTerminalDriverState>()
  const cleanups = new Map<string, () => void | Promise<void>>()
  const startedSessions: FakeSession[] = []
  const deliveredFrames: { connectionId: string; label: string }[] = []
  let seq = 0

  const controller = new RuntimeBrowserScreencastController({
    getCommands: () => ({
      browserScreencast: async (params, stream) => {
        const page = params.page ?? 'default-page'
        const subscriptionId = `sub:${page}:${++seq}`
        const teardown = createDeferred()
        const sessionRecord: FakeSession = {
          page,
          subscriptionId,
          stopCalled: false,
          finishTeardown: () => teardown.resolve(),
          pushFrame: (label: string) => stream.sendBinary(new TextEncoder().encode(label))
        }
        startedSessions.push(sessionRecord)

        return {
          subscriptionId,
          ready: {
            type: 'ready',
            subscriptionId,
            browserPageId: page,
            format: 'jpeg',
            tab: {
              browserPageId: page,
              index: 0,
              url: `https://example.test/${page}`,
              title: page,
              active: true
            }
          },
          flushPendingFrame: () => {
            sessionRecord.pushFrame(`${page}:initial`)
          },
          startViewerEvents: () => {},
          session: {
            done: teardown.promise,
            stop: () => {
              sessionRecord.stopCalled = true
            },
            updateViewport: async () => {}
          }
        }
      }
    }),
    registerSubscriptionCleanup: (subscriptionId, cleanup) => {
      cleanups.set(subscriptionId, cleanup)
    },
    cleanupSubscription: (subscriptionId) => {
      cleanups.delete(subscriptionId)
    },
    getDriver: (browserPageId) => drivers.get(browserPageId) ?? { kind: 'desktop' },
    setDriver: (browserPageId, next) => {
      drivers.set(browserPageId, next)
    },
    notifyRemoteViewersChanged: () => {}
  })

  const startStream = (connectionId: string, page: string) => {
    const events: BrowserScreencastResult[] = []
    const ready = createDeferred()
    const sendBinary: RpcBinarySender = (bytes) => {
      deliveredFrames.push({ connectionId, label: new TextDecoder().decode(bytes) })
      return true
    }
    const done = controller.start(
      { worktree: 'id:wt-1', page, format: 'jpeg' },
      {
        connectionId,
        clientKind: 'mobile',
        sendBinary,
        emit: (event) => {
          events.push(event)
          if (event.type === 'ready') {
            ready.resolve()
          }
        }
      }
    )
    return { done, ready: ready.promise, events }
  }

  return { controller, startedSessions, deliveredFrames, startStream }
}

describe('RuntimeBrowserScreencastController ownership across paused replacements', () => {
  it('does not let a paused switch-back replacement overwrite a newer tab owner (A -> B -> A -> C)', async () => {
    const { startedSessions, deliveredFrames, startStream } = createControllerHarness()

    const a1 = startStream('conn-1', 'page-a')
    await a1.ready
    const sessionA1 = startedSessions[0]!
    expect(sessionA1.page).toBe('page-a')

    // Switch A -> B: A1 begins async teardown while B1 starts immediately.
    const b1 = startStream('conn-1', 'page-b')
    await b1.ready
    const sessionB1 = startedSessions[1]!
    expect(sessionA1.stopCalled).toBe(true)
    expect(sessionB1.page).toBe('page-b')

    // Switch B -> A while A1's teardown is still pending: A2 pauses on A1's teardown.
    const a2 = startStream('conn-1', 'page-a')
    expect(sessionB1.stopCalled).toBe(true)

    // While A2 is paused, switch to C: C1 becomes the current owner for conn-1.
    const c1 = startStream('conn-1', 'page-c')
    await c1.ready
    const sessionC1 = startedSessions[2]!
    expect(sessionC1.page).toBe('page-c')

    deliveredFrames.length = 0

    // Finish A1 and B1 teardowns so A2 resumes.
    sessionA1.finishTeardown()
    sessionB1.finishTeardown()
    await Promise.all([a1.done, b1.done])
    await Promise.resolve()
    await Promise.resolve()

    // A2 was superseded by C1 and must never start, emit ready, or send page-a frames.
    expect(startedSessions.map((s) => s.page)).toEqual(['page-a', 'page-b', 'page-c'])
    expect(a2.events).toEqual([])
    expect(deliveredFrames).toEqual([])
    expect(sessionC1.stopCalled).toBe(false)
    await a2.done

    // Stale A1 cannot write late binary frames; live C1 still delivers frames.
    expect(sessionA1.pushFrame('page-a:late')).toBe(false)
    expect(sessionC1.pushFrame('page-c:live')).toBe(true)
    expect(deliveredFrames).toEqual([{ connectionId: 'conn-1', label: 'page-c:live' }])

    // C1 must still be tracked as activeByConnection so a subsequent switch cancels C1 cleanly.
    const d1 = startStream('conn-1', 'page-d')
    await d1.ready
    const sessionD1 = startedSessions[3]!
    expect(sessionC1.stopCalled).toBe(true)

    sessionC1.finishTeardown()
    sessionD1.finishTeardown()
    await Promise.all([c1.done, d1.done])
  })

  it('does not let a paused same-page replacement cancel a newer tab switch (A1 -> A2 -> C1)', async () => {
    const { startedSessions, deliveredFrames, startStream } = createControllerHarness()

    const a1 = startStream('conn-1', 'page-a')
    await a1.ready
    const sessionA1 = startedSessions[0]!

    // Same-page replacement pauses awaiting A1 teardown.
    const a2 = startStream('conn-1', 'page-a')
    expect(sessionA1.stopCalled).toBe(true)

    // Before A1 finishes tearing down, the client switches to page-c.
    const c1 = startStream('conn-1', 'page-c')
    await c1.ready
    const sessionC1 = startedSessions[1]!
    expect(sessionC1.page).toBe('page-c')

    deliveredFrames.length = 0
    sessionA1.finishTeardown()
    await a1.done
    await Promise.resolve()
    await Promise.resolve()

    // Superseded A2 must exit without cancelling C1 or starting a new page-a stream.
    expect(startedSessions.map((s) => s.page)).toEqual(['page-a', 'page-c'])
    expect(a2.events).toEqual([])
    expect(deliveredFrames).toEqual([])
    expect(sessionC1.stopCalled).toBe(false)
    await a2.done
    expect(sessionC1.pushFrame('page-c:live')).toBe(true)
    expect(deliveredFrames).toEqual([{ connectionId: 'conn-1', label: 'page-c:live' }])

    sessionC1.finishTeardown()
    await c1.done
  })
})
