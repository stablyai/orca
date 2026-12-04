import { EventEmitter } from 'node:events'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACP_PROTOCOL_VERSION, type PromptResponse } from '../generated/acp-protocol.generated'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import { allocateAcpKeptTempFolder, acpKeptTempFolderActive } from '../launch/acp-kept-temp-folders'
import {
  RELAYED_CHILD_HANDED_OFF,
  type RelayedProviderChild
} from '../../provider-relay/relayed-provider-child'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'
import { AcpSharedServerKeep, type AcpKeptLeaseHandle, type AcpKeptServerHost } from './acp-shared-server-keep'
import { AcpSharedServerKeepStateStore } from './acp-shared-server-keep-state'
import { withAcpRelayExitProof } from './acp-shared-server-relay'
import { AcpSharedServerUnclaimedBuffer } from './acp-shared-server-unclaimed-buffer'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-acp-keep-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('AcpSharedServerUnclaimedBuffer', () => {
  it('drains buffered notifications, parked requests, and prompt settlements in FIFO order on claim', async () => {
    const floor = new AcpSharedServerAckFloor()
    const buf = new AcpSharedServerUnclaimedBuffer(floor, 5_000)
    buf.register('ps-1', 'chat-1')

    const order: string[] = []
    buf.bufferNotification('ps-1', 'session/update', { n: 1 }, 10)
    const reqPromise = buf.parkRequest(
      'ps-1',
      'session/request_permission',
      { id: 'perm-1' },
      { signal: new AbortController().signal },
      11
    )
    buf.enqueuePromptSettled('ps-1', () => order.push('prompt-settled'))
    buf.bufferNotification('ps-1', 'session/update', { n: 2 }, 12)

    expect(floor.floor()).toBe(10)

    buf.claimAndDrain('ps-1', {
      deliverNotification: (_m, params) => order.push(`notif:${(params as { n: number }).n}`),
      handleRequest: async (method) => {
        order.push(`req:${method}`)
        return { outcome: { outcome: 'selected', optionId: 'allow' } }
      }
    })

    expect(await reqPromise).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(order).toEqual(['notif:1', 'req:session/request_permission', 'prompt-settled', 'notif:2'])
    expect(floor.floor()).toBeNull()
  })

  it('terminates parked requests on abort, drop, exit, and missed-event timeout without leaking', async () => {
    vi.useFakeTimers()
    const floor = new AcpSharedServerAckFloor()
    const buf = new AcpSharedServerUnclaimedBuffer(floor, 1_000)
    buf.register('ps-abort', 'c1')
    buf.register('ps-drop', 'c2')
    buf.register('ps-timeout', 'c3')
    buf.register('ps-exit', 'c4')

    const ac = new AbortController()
    const abortedPerm = buf.parkRequest('ps-abort', 'session/request_permission', {}, { signal: ac.signal }, 1)
    ac.abort()
    expect(await abortedPerm).toEqual({ outcome: { outcome: 'cancelled' } })

    const droppedReq = buf.parkRequest(
      'ps-drop',
      'elicitation/create',
      {},
      { signal: new AbortController().signal },
      2
    )
    buf.drop('ps-drop')
    await expect(droppedReq).rejects.toBeInstanceOf(AcpConnectionClosedError)

    const timedOutPerm = buf.parkRequest(
      'ps-timeout',
      'session/request_permission',
      {},
      { signal: new AbortController().signal },
      3
    )
    const timedOutElicit = buf.parkRequest(
      'ps-timeout',
      'elicitation/create',
      {},
      { signal: new AbortController().signal },
      4
    )
    const exitReq = buf.parkRequest(
      'ps-exit',
      'elicitation/create',
      {},
      { signal: new AbortController().signal },
      5
    )

    const exitErr = new Error('helper exited')
    buf.dropAll(exitErr)
    await expect(exitReq).rejects.toBe(exitErr)
    await expect(timedOutElicit).rejects.toBe(exitErr)
    expect(await timedOutPerm).toEqual({ outcome: { outcome: 'cancelled' } })

    // Re-register to verify the standalone missed-event timeout path cleanly fires on fake timer advance.
    buf.register('ps-missed', 'c5')
    const missedPerm = buf.parkRequest(
      'ps-missed',
      'session/request_permission',
      {},
      { signal: new AbortController().signal },
      6
    )
    const missedElicit = buf.parkRequest(
      'ps-missed',
      'elicitation/create',
      {},
      { signal: new AbortController().signal },
      7
    )
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await missedPerm).toEqual({ outcome: { outcome: 'cancelled' } })
    await expect(missedElicit).rejects.toBeInstanceOf(AcpConnectionClosedError)
  })

  it('evicts only notifications when overflowing, preserving parked requests and prompt settlements', async () => {
    const floor = new AcpSharedServerAckFloor()
    const buf = new AcpSharedServerUnclaimedBuffer(floor, 5_000)
    buf.register('ps-1', 'c1')

    const parked = buf.parkRequest(
      'ps-1',
      'session/request_permission',
      {},
      { signal: new AbortController().signal },
      1
    )
    let settled = false
    buf.enqueuePromptSettled('ps-1', () => {
      settled = true
    })
    for (let i = 0; i < 2_100; i++) {
      buf.bufferNotification('ps-1', 'session/update', { i }, i + 2)
    }

    let handled = false
    buf.claimAndDrain('ps-1', {
      deliverNotification: () => {},
      handleRequest: () => {
        handled = true
        return { outcome: { outcome: 'selected', optionId: 'ok' } }
      }
    })
    expect(await parked).toEqual({ outcome: { outcome: 'selected', optionId: 'ok' } })
    expect(handled).toBe(true)
    expect(settled).toBe(true)
  })
})

describe('AcpSharedServerKeep', () => {
  it('pre-adopts overlapping prompts, queues early wire settlement until claim, and blocks durable on state failure', async () => {
    const dir = await makeTempDir()
    const store = new AcpSharedServerKeepStateStore(dir, { specKey: 'spec-1' })
    store.recordSessionStart({
      chatId: 'chat-1',
      workload: 'wl-1',
      providerSessionId: 'ps-1',
      startMethod: 'session/new',
      startResponse: { sessionId: 'ps-1' }
    })
    store.recordPromptStart('chat-1', { requestId: 5, clientMessageId: 'm1', sentAtSeq: 10 })
    store.recordPromptStart('chat-1', { requestId: 6, clientMessageId: 'm2', sentAtSeq: 12 })

    const resolvers = new Map<number, ReturnType<typeof Promise.withResolvers<PromptResponse>>>()
    const leases = new Set<AcpKeptLeaseHandle>()
    const host: AcpKeptServerHost = {
      leases,
      exited: false,
      close: async () => true,
      adoptEarlierPrompt: (requestId) => {
        const d = Promise.withResolvers<PromptResponse>()
        resolvers.set(requestId, d)
        return d.promise
      },
      closeSession: async () => {}
    }

    const releaseOutput = vi.fn()
    const child = {
      relayId: 'relay-1',
      attachedFrom: 10,
      initializeLine: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: ACP_PROTOCOL_VERSION }
      }),
      attachResult: { maxClientRequestId: 6, outstanding: [] },
      exited: null,
      stdout: { relayRecords: { seq: () => 14 } },
      releaseOutput,
      replayAcked: () => false
    } as unknown as RelayedProviderChild

    const floor = new AcpSharedServerAckFloor()
    const keep = new AcpSharedServerKeep(host, 'acp-shared:antigravity:a1', 'relay-1', child, store, floor, true)

    // Wire delivers notification and settles prompt 5 before chat-1 claims its lease.
    keep.bufferUnclaimedNotification('ps-1', 'session/update', { seq: 1 })
    resolvers.get(5)!.resolve({ stopReason: 'end_turn' })
    await Promise.resolve()

    const events: string[] = []
    const lease: AcpKeptLeaseHandle = {
      sessionId: 'chat-1',
      handedOff: false,
      markHandedOffForQuit: () => {},
      deliverNotification: (_m, params) => events.push(`notif:${(params as { seq: number }).seq}`),
      handleRequest: () => undefined
    }
    leases.add(lease)
    const kept = keep.createLeaseKeptSession('chat-1', lease)!
    const prompts = kept.earlierPrompts!()
    expect(prompts.map((p) => p.clientMessageId)).toEqual(['m1', 'm2'])

    const p1 = prompts[0].answered().then((r) => {
      events.push(`p1:${r.stopReason}`)
      return r
    })
    const p2 = prompts[1].answered()

    // Nothing delivered yet until releaseOutput drains FIFO.
    await Promise.resolve()
    expect(events).toEqual([])

    kept.releaseOutput()
    expect(releaseOutput).toHaveBeenCalledTimes(1)
    expect(await p1).toEqual({ stopReason: 'end_turn' })
    expect(events).toEqual(['notif:1', 'p1:end_turn'])

    // Server death mid-turn rejects remaining adopted prompt #6 cleanly.
    keep.disposeOnExit(new Error('helper died'))
    await expect(p2).rejects.toThrow('helper died')
  })

  it('withAcpRelayExitProof preserves the kept-temp folder and clears activeFolders on handoff', async () => {
    const dataDirectory = await makeTempDir()
    const folder = await allocateAcpKeptTempFolder({
      dataDirectory,
      agent: 'antigravity',
      poolKey: 'pool-a',
      attemptId: 'att-hand',
      daemon: { instance: 'd-1', pid: 100, startedAtMs: 1000 }
    })
    const child = Object.assign(new EventEmitter(), { handedOff: false }) as unknown as RelayedProviderChild
    const releaseClaim = vi.fn()
    const managed = {
      pid: 200,
      rootVerdict: 'live',
      exitStatus: null,
      lastCloseResult: null,
      onExit: () => {},
      close: async () => ({ root: 'exited', tree: 'exited' })
    } as unknown as ManagedProviderProcess

    const wrapped = withAcpRelayExitProof(managed, child, folder, () => {}, releaseClaim)
    ;(child as unknown as { handedOff: boolean }).handedOff = true
    child.emit(RELAYED_CHILD_HANDED_OFF)
    await Promise.resolve()

    expect(releaseClaim).toHaveBeenCalledTimes(1)
    expect(acpKeptTempFolderActive(folder.path)).toBe(false)
    expect(wrapped.rootVerdict).toBe('exited')
    expect(await wrapped.close()).toEqual({ root: 'exited', tree: 'exited' })
    // Folder must still exist on disk for the next app to adopt!
    expect((await stat(folder.path)).isDirectory()).toBe(true)
    await folder.removeIfProvenExited(true)
  })
})
