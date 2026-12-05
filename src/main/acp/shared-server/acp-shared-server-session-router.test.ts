import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  acpKeptTempFolderActive,
  acpSharedRelayAttemptId,
  adoptAcpKeptTempFolderForRelay,
  allocateAcpKeptTempFolder
} from '../launch/acp-kept-temp-folders'
import { AcpRelayTurns } from '../process/acp-relay-turns'
import type { AcpSharedServerLease } from './acp-shared-server-lease'
import { AcpSharedServerSessionRouter } from './acp-shared-server-session-router'

function fakeLease(events: string[]): AcpSharedServerLease {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Router calls only delivery hooks on a bound lease.
  return {
    deliverNotification: (method: string, params: unknown) => {
      events.push(`notify:${method}:${JSON.stringify(params)}`)
    },
    handleRequest: (method: string, params: unknown) => {
      events.push(`request:${method}:${JSON.stringify(params)}`)
      return { outcome: { outcome: 'selected', optionId: 'allow' } }
    }
  } as unknown as AcpSharedServerLease
}

describe('AcpSharedServerSessionRouter unrouted frames', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds unclaimed notifications, requests, and settlements in order and drains them on claim', async () => {
    let seq = 10
    const router = new AcpSharedServerSessionRouter()
    router.configureKeep({
      holdUnclaimed: (id) => id === 'sA',
      currentSeq: () => seq,
      onNotification: () => {}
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
    expect(router.unrouted.earliestSeq()).toBe(10)

    router.register('sA', fakeLease(events))
    expect(await reqPromise).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(router.unrouted.earliestSeq()).toBeNull()
    expect(events).toEqual([
      'notify:session/update:{"sessionId":"sA","n":1}',
      'settled:sA',
      'request:session/request_permission:{"sessionId":"sA","tool":"bash"}'
    ])
  })

  it('sweeps unclaimed frames after the TTL when the session never opens (missed event)', async () => {
    vi.useFakeTimers()
    let seq = 5
    const changed = vi.fn()
    const router = new AcpSharedServerSessionRouter(changed)
    router.configureKeep({
      holdUnclaimed: (id) => id === 'never-opened',
      currentSeq: () => seq,
      onNotification: () => {}
    })
    let settled = false
    const perm = Promise.resolve(
      router.routeRequest(
        'session/request_permission',
        { sessionId: 'never-opened' },
        { id: 2, signal: new AbortController().signal }
      )
    )
    seq = 6
    const unknown = Promise.resolve(
      router.routeRequest(
        'custom/unknown',
        { sessionId: 'never-opened' },
        { id: 3, signal: new AbortController().signal }
      )
    ).catch((err: unknown) => err)
    router.enqueueSettlement('never-opened', () => {
      settled = true
    })
    expect(router.unrouted.earliestSeq()).toBe(5)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(await perm).toEqual({ outcome: { outcome: 'cancelled' } })
    expect(await unknown).toBeInstanceOf(Error)
    expect(settled).toBe(true)
    expect(router.unrouted.earliestSeq()).toBeNull()
    expect(changed).toHaveBeenCalled()
  })

  it('evicts the oldest unclaimed session bucket past the 2000-frame cap and settles it', async () => {
    const router = new AcpSharedServerSessionRouter()
    router.configureKeep({
      holdUnclaimed: () => true,
      currentSeq: () => 1,
      onNotification: () => {}
    })
    const perm = Promise.resolve(
      router.routeRequest(
        'session/request_permission',
        { sessionId: 'oldest' },
        { id: 4, signal: new AbortController().signal }
      )
    )
    for (let i = 0; i < 2_000; i += 1) {
      router.routeNotification('session/update', { sessionId: 'flood', i })
    }
    expect(await perm).toEqual({ outcome: { outcome: 'cancelled' } })
  })
})

describe('AcpRelayTurns overlapping prompt steering', () => {
  it('holds the ack floor until both overlapping prompts settle', async () => {
    const turns = new AcpRelayTurns()
    const floor = turns.ackFloor()
    const first = Promise.withResolvers<string>()
    const second = Promise.withResolvers<string>()

    const p1 = turns.track((onId) => {
      onId(1)
      return first.promise
    })
    floor.observe(
      10,
      JSON.stringify({
        method: 'session/update',
        params: {
          sessionId: 'sA',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'a' }
          }
        }
      })
    )
    expect(floor.floor(10)).toBe(10)

    const p2 = turns.track((onId) => {
      onId(2)
      return second.promise
    })
    first.resolve('ok1')
    await p1
    // First prompt ended, second still running: floor stays held.
    expect(floor.floor(10)).toBe(10)

    second.resolve('ok2')
    await p2
    expect(floor.floor(10)).toBeNull()
  })
})

describe('adoptAcpKeptTempFolderForRelay', () => {
  it('adopts a preserved kept folder by relayId and preserves it on non-exited release', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'acp-adopt-'))
    try {
      const created = await allocateAcpKeptTempFolder({
        dataDirectory: dir,
        agent: 'antigravity',
        poolKey: 'pool-1',
        daemon: { instance: 'inst-1', pid: 1234, startedAtMs: 1_000 }
      })
      await created.updateOwner({ relayId: 'relay-1', observedAtMs: 2_000 })
      await created.removeIfProvenExited(false)
      expect(acpKeptTempFolderActive(created.path)).toBe(false)
      expect(existsSync(created.path)).toBe(true)

      expect(
        acpSharedRelayAttemptId(`acp-shared:antigravity:${created.attemptId}`, 'antigravity')
      ).toBe(created.attemptId)
      const adopted = await adoptAcpKeptTempFolderForRelay({
        dataDirectory: dir,
        agent: 'antigravity',
        poolKey: 'pool-1',
        relayId: 'relay-1',
        daemonInstance: 'inst-1'
      })
      expect(adopted?.path).toBe(created.path)
      expect(acpKeptTempFolderActive(created.path)).toBe(true)
      await adopted!.removeIfProvenExited(true)
      expect(existsSync(created.path)).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
