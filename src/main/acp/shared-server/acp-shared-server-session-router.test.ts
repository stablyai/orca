import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { AcpLeaseEventDispatcher } from './acp-shared-server-lease-state'
import { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'
import type { AcpSharedServerHost } from './acp-shared-server-types'

function bindWithDispatcher(
  router: AcpSharedServerSessionRouter,
  sessionId: string,
  events: string[],
  opts?: { paused?: boolean }
) {
  const dispatcher = new AcpLeaseEventDispatcher({}, () => {})
  if (opts?.paused) {
    dispatcher.pause()
  }
  let closed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test host exposes only session registration hooks.
  const host = {
    registerSession: (id: string, lease: AcpSharedServerLease) => router.register(id, lease),
    unregisterSession: (id: string, lease: AcpSharedServerLease) => router.unregister(id, lease)
  } as unknown as AcpSharedServerHost
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test lease exposes only delivery and close hooks.
  const lease = {
    get closed() {
      return closed
    },
    handleServerLost: () => {
      if (closed) {
        return
      }
      closed = true
      dispatcher.unbind(host, lease)
      dispatcher.clear()
    },
    deliverNotification: (method: string, params: unknown) => {
      if (opts?.paused) {
        dispatcher.deliverNotification(closed, method, params, lease.handleServerLost)
      } else {
        events.push(`notify:${method}:${JSON.stringify(params)}`)
      }
    },
    handleRequest: (method: string, params: unknown) => {
      events.push(`request:${method}:${JSON.stringify(params)}`)
      return { outcome: { outcome: 'selected', optionId: 'allow' } }
    }
  } as unknown as AcpSharedServerLease
  dispatcher.bind(host, lease, sessionId)
  return { dispatcher, lease }
}

describe('AcpSharedServerSessionRouter unrouted frames', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds unclaimed notifications, requests, and settlements in order and drains them on claim', async () => {
    let seq = 10
    const discarded: string[] = []
    const router = new AcpSharedServerSessionRouter()
    router.configureKeep({
      holdUnclaimed: (id) => id === 'sA',
      currentSeq: () => seq,
      onNotification: () => {},
      onDiscarded: (id) => discarded.push(id)
    })
    const events: string[] = []
    router.routeNotification('session/update', { sessionId: 'sA', n: 1 })
    seq = 11
    const reqPromise = Promise.resolve(
      router.routeRequest(
        'session/request_permission',
        { sessionId: 'sA', tool: 'bash' },
        { id: 1, signal: new AbortController().signal }
      )
    )
    seq = 12
    expect(router.enqueueSettlement('sA', () => events.push('settled:sA'))).toBe(true)

    bindWithDispatcher(router, 'sA', events)
    expect(await reqPromise).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(discarded).toEqual([])
    expect(events).toEqual([
      'notify:session/update:{"sessionId":"sA","n":1}',
      'settled:sA',
      'request:session/request_permission:{"sessionId":"sA","tool":"bash"}'
    ])
  })
})
