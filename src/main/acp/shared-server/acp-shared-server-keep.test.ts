import { EventEmitter } from 'node:events'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACP_PROTOCOL_VERSION, type PromptResponse } from '../generated/acp-protocol.generated'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import { acpKeptTempFolderActive, allocateAcpKeptTempFolder } from '../launch/acp-kept-temp-folders'
import {
  RELAYED_CHILD_HANDED_OFF,
  type RelayedProviderChild
} from '../../provider-relay/relayed-provider-child'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import { installProviderRelayRoute } from '../../provider-relay/provider-relay-route'
import { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'
import {
  AcpSharedServerKeep,
  type AcpKeptLeaseHandle,
  type AcpKeptServerHost
} from './acp-shared-server-keep'
import { AcpSharedServerKeepStateStore } from './acp-shared-server-keep-state'
import { withAcpRelayExitProof } from './acp-shared-server-relay-reattach'
import { AcpSharedServerUnclaimedBuffer } from './acp-shared-server-unclaimed-buffer'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-acp-keep-'))
  tempDirs.push(dir)
  return dir
}

const reqCtx = (id: number, signal = new AbortController().signal) => ({ id, signal })

const readNumberProp = (params: unknown, key: 'n' | 'seq'): number => {
  if (typeof params !== 'object' || params === null) {
    return -1
  }
  const entry = Object.entries(params).find(([k]) => k === key)
  return typeof entry?.[1] === 'number' ? entry[1] : -1
}

afterEach(async () => {
  vi.useRealTimers()
  installProviderRelayRoute(null)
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
      reqCtx(1),
      11
    )
    buf.enqueuePromptSettled('ps-1', () => order.push('prompt-settled'))
    buf.bufferNotification('ps-1', 'session/update', { n: 2 }, 12)

    expect(floor.floor()).toBe(10)

    buf.claimAndDrain('ps-1', {
      deliverNotification: (_m, params) => order.push(`notif:${readNumberProp(params, 'n')}`),
      handleRequest: async (method) => {
        order.push(`req:${method}`)
        return { outcome: { outcome: 'selected', optionId: 'allow' } }
      }
    })

    expect(await reqPromise).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(order).toEqual([
      'notif:1',
      'req:session/request_permission',
      'prompt-settled',
      'notif:2'
    ])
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
    const abortedPerm = buf.parkRequest(
      'ps-abort',
      'session/request_permission',
      {},
      reqCtx(1, ac.signal),
      1
    )
    ac.abort()
    expect(await abortedPerm).toEqual({ outcome: { outcome: 'cancelled' } })

    const droppedReq = buf.parkRequest('ps-drop', 'elicitation/create', {}, reqCtx(2), 2)
    buf.drop('ps-drop')
    await expect(droppedReq).rejects.toBeInstanceOf(AcpConnectionClosedError)

    const timedOutPerm = buf.parkRequest(
      'ps-timeout',
      'session/request_permission',
      {},
      reqCtx(3),
      3
    )
    const timedOutElicit = buf.parkRequest('ps-timeout', 'elicitation/create', {}, reqCtx(4), 4)
    const exitReq = buf.parkRequest('ps-exit', 'elicitation/create', {}, reqCtx(5), 5)

    const exitErr = new Error('helper exited')
    buf.dropAll(exitErr)
    await expect(exitReq).rejects.toBe(exitErr)
    await expect(timedOutElicit).rejects.toBe(exitErr)
    expect(await timedOutPerm).toEqual({ outcome: { outcome: 'cancelled' } })

    // Re-register to verify the standalone missed-event timeout path cleanly fires on fake timer advance.
    buf.register('ps-missed', 'c5')
    const missedPerm = buf.parkRequest('ps-missed', 'session/request_permission', {}, reqCtx(6), 6)
    const missedElicit = buf.parkRequest('ps-missed', 'elicitation/create', {}, reqCtx(7), 7)
    const missedElicitCheck = expect(missedElicit).rejects.toBeInstanceOf(AcpConnectionClosedError)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await missedPerm).toEqual({ outcome: { outcome: 'cancelled' } })
    await missedElicitCheck
  })

  it('delivers 3,000 small notifications without loss, enforces byte caps, and records truncation when overflowing', async () => {
    const floor = new AcpSharedServerAckFloor()
    const full = new AcpSharedServerUnclaimedBuffer(floor, 5_000)
    full.register('ps-3k', 'c-3k')
    for (let i = 0; i < 3_000; i += 1) {
      full.bufferNotification('ps-3k', 'session/update', { i }, i + 1)
    }
    expect(full.truncatedThrough('ps-3k')).toBe(0)
    let count = 0
    full.claimAndDrain('ps-3k', {
      deliverNotification: () => {
        count += 1
      },
      handleRequest: () => undefined
    })
    expect(count).toBe(3_000)

    // Small byte budget forces eviction while preserving parked requests & prompt settlements and marking truncation.
    const capped = new AcpSharedServerUnclaimedBuffer(floor, 5_000, 1_024, 2_048)
    capped.register('ps-1', 'c1')
    capped.register('ps-2', 'c2')
    const parked = capped.parkRequest('ps-1', 'session/request_permission', {}, reqCtx(1), 1)
    let settled = false
    capped.enqueuePromptSettled('ps-1', () => {
      settled = true
    })
    for (let i = 0; i < 40; i += 1) {
      capped.bufferNotification('ps-1', 'session/update', { text: 'x'.repeat(80), i }, i + 2)
      capped.bufferNotification('ps-2', 'session/update', { text: 'y'.repeat(80), i }, i + 50)
    }
    expect(capped.bufferedBytes).toBeLessThanOrEqual(2_048)
    expect(capped.truncatedThrough('ps-1')).toBeGreaterThan(0)

    let handled = false
    capped.claimAndDrain('ps-1', {
      deliverNotification: () => {},
      handleRequest: () => {
        handled = true
        return { outcome: { outcome: 'selected', optionId: 'ok' } }
      }
    })
    expect(await parked).toEqual({ outcome: { outcome: 'selected', optionId: 'ok' } })
    expect(handled).toBe(true)
    expect(settled).toBe(true)

    // Deeply nested payloads (> depth 8) cannot bypass the byte cap, and oversized frames never evict queued frames.
    const deep = new AcpSharedServerUnclaimedBuffer(floor, 5_000, 1_024, 2_048)
    deep.register('ps-deep', 'c-deep')
    deep.bufferNotification('ps-deep', 'session/update', { keep: 'first' }, 1)
    let nested: Record<string, unknown> = { blob: 'z'.repeat(4_096) }
    for (let d = 0; d < 14; d += 1) {
      nested = { child: nested }
    }
    deep.bufferNotification('ps-deep', 'session/update', nested, 2)
    expect(deep.bufferedBytes).toBeLessThanOrEqual(1_024)
    expect(deep.truncatedThrough('ps-deep')).toBe(2)
    const deliveredDeep: unknown[] = []
    deep.claimAndDrain('ps-deep', {
      deliverNotification: (_m, params) => deliveredDeep.push(params),
      handleRequest: () => undefined
    })
    expect(deliveredDeep).toEqual([{ keep: 'first' }])

    // 30,000 notifications overflowing a small byte cap run in O(1) amortized per eviction.
    const flood = new AcpSharedServerUnclaimedBuffer(floor, 5_000, 4_096, 8_192)
    flood.register('ps-flood', 'c-flood')
    for (let i = 0; i < 30_000; i += 1) {
      flood.bufferNotification('ps-flood', 'session/update', { i, text: 'a'.repeat(64) }, i + 1)
    }
    expect(flood.bufferedBytes).toBeLessThanOrEqual(4_096)
    expect(flood.truncatedThrough('ps-flood')).toBeGreaterThan(29_000)
  })
})

describe('AcpSharedServerKeep', () => {
  it('pre-adopts overlapping prompts, queues early wire settlement until claim, and rejects on exit', async () => {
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
      isExited: () => false,
      close: async () => true,
      adoptEarlierPrompt: (requestId) => {
        const d = Promise.withResolvers<PromptResponse>()
        resolvers.set(requestId, d)
        return d.promise
      },
      closeSession: async () => {}
    }

    const releaseOutput = vi.fn()
    const rawChild = {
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
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial RelayedProviderChild test double
    const child = rawChild as unknown as RelayedProviderChild

    const floor = new AcpSharedServerAckFloor()
    const keep = new AcpSharedServerKeep(
      host,
      'acp-shared:antigravity:a1',
      'relay-1',
      child,
      store,
      floor,
      true
    )

    keep.bufferUnclaimedNotification('ps-1', 'session/update', { seq: 1 })
    resolvers.get(5)!.resolve({ stopReason: 'end_turn' })
    await Promise.resolve()

    const events: string[] = []
    const lease: AcpKeptLeaseHandle = {
      sessionId: 'chat-1',
      handedOff: false,
      markHandedOffForQuit: () => {},
      deliverNotification: (_m, params) => events.push(`notif:${readNumberProp(params, 'seq')}`),
      handleRequest: () => undefined
    }
    leases.add(lease)
    const kept = keep.createLeaseKeptSession('chat-1', lease)!
    const prompts = kept.earlierPrompts!()
    expect(prompts.map((p) => p.clientMessageId)).toEqual(['m1', 'm2'])

    const p1 = prompts[0].answered((r) => events.push(`p1-sync:${r.stopReason}`))
    const p2 = prompts[1].answered()

    await Promise.resolve()
    expect(events).toEqual([])

    kept.releaseOutput()
    expect(releaseOutput).toHaveBeenCalledTimes(1)
    // Prompt settlement callback ran synchronously inside claimAndDrain in wire order.
    expect(events).toEqual(['notif:1', 'p1-sync:end_turn'])
    expect(await p1).toEqual({ stopReason: 'end_turn' })

    keep.disposeOnExit(new Error('helper died'))
    await expect(p2).rejects.toThrow('helper died')
  })

  it('clears adopted prompts and ackFloor turns on dropSession and bounds endedChats', async () => {
    const dir = await makeTempDir()
    const store = new AcpSharedServerKeepStateStore(dir, { specKey: 'spec-1' })
    store.recordSessionStart({
      chatId: 'chat-drop',
      workload: 'wl-1',
      providerSessionId: 'ps-drop',
      startMethod: 'session/new',
      startResponse: { sessionId: 'ps-drop' }
    })
    store.recordPromptStart('chat-drop', { requestId: 9, clientMessageId: 'm-drop', sentAtSeq: 12 })

    const leases = new Set<AcpKeptLeaseHandle>()
    const host: AcpKeptServerHost = {
      leases,
      isExited: () => false,
      close: async () => true,
      adoptEarlierPrompt: () => new Promise<PromptResponse>(() => {}),
      closeSession: async () => {}
    }
    const rawChild = {
      relayId: 'relay-drop',
      attachedFrom: 10,
      initializeLine: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: ACP_PROTOCOL_VERSION }
      }),
      attachResult: { maxClientRequestId: 9, outstanding: [] },
      exited: null,
      stdout: { relayRecords: { seq: () => 15 } },
      releaseOutput: () => {},
      replayAcked: () => false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial RelayedProviderChild test double
    const child = rawChild as unknown as RelayedProviderChild
    const floor = new AcpSharedServerAckFloor()
    const keep = new AcpSharedServerKeep(
      host,
      'acp-shared:antigravity:a2',
      'relay-drop',
      child,
      store,
      floor,
      true
    )
    expect(floor.floor()).toBe(12)
    keep.dropSession('chat-drop')
    expect(floor.floor()).toBeNull()

    for (let i = 0; i < 600; i += 1) {
      keep.partEnded(`ended-${i}`, `wl-${i}`)
    }
    expect(keep.endedChats.size).toBeLessThanOrEqual(512)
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
    const childEmitter = Object.assign(new EventEmitter(), { handedOff: false })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial RelayedProviderChild test double
    const child = childEmitter as unknown as RelayedProviderChild
    const releaseClaim = vi.fn()
    const rawManaged = {
      pid: 200,
      rootVerdict: 'live',
      exitStatus: null,
      lastCloseResult: null,
      onExit: () => {},
      close: async () => ({ root: 'exited', tree: 'exited' })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial ManagedProviderProcess test double
    const managed = rawManaged as unknown as ManagedProviderProcess

    const wrapped = withAcpRelayExitProof(managed, child, folder, () => {}, releaseClaim)
    childEmitter.handedOff = true
    childEmitter.emit(RELAYED_CHILD_HANDED_OFF)
    await Promise.resolve()

    expect(releaseClaim).toHaveBeenCalledTimes(1)
    expect(acpKeptTempFolderActive(folder.path)).toBe(false)
    expect(wrapped.rootVerdict).toBe('exited')
    expect(await wrapped.close()).toEqual({ root: 'exited', tree: 'exited' })
    expect((await stat(folder.path)).isDirectory()).toBe(true)
    await folder.removeIfProvenExited(true)
  })

  it('withAcpRelayExitProof.close awaits kept-temp folder removal before resolving', async () => {
    const dataDirectory = await makeTempDir()
    const baseFolder = await allocateAcpKeptTempFolder({
      dataDirectory,
      agent: 'antigravity',
      poolKey: 'pool-close-await',
      attemptId: 'att-close-await',
      daemon: { instance: 'd-1', pid: 100, startedAtMs: 1000 }
    })
    await baseFolder.updateOwner({
      relayId: 'r-close-await',
      observedAtMs: 1001,
      agentProcess: { pid: 201, startedAtMs: 1001 }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal DaemonClient test double
    const fakeClient = {
      getDaemonIdentity: () => ({ launchNonce: 'd-1', pid: 100, startedAtMs: 1000 }),
      request: async () => ({ closed: true })
    } as unknown as DaemonClient
    installProviderRelayRoute({
      current: async () => fakeClient,
      all: async () => [fakeClient],
      appVersion: '1.0.0',
      idleStopMs: () => null
    })
    const removalStarted = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    let removed = false
    const folder = {
      ...baseFolder,
      removeIfProvenExited: async (proven: boolean) => {
        removalStarted.resolve()
        await gate.promise
        await baseFolder.removeIfProvenExited(proven)
        removed = true
      }
    }
    const childEmitter = Object.assign(new EventEmitter(), { handedOff: false })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial RelayedProviderChild test double
    const child = childEmitter as unknown as RelayedProviderChild
    const rawManaged = {
      pid: 201,
      rootVerdict: 'live',
      exitStatus: null,
      lastCloseResult: null,
      onExit: () => {},
      close: async () => ({ root: 'exited', tree: 'exited' })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial ManagedProviderProcess test double
    const managed = rawManaged as unknown as ManagedProviderProcess

    const wrapped = withAcpRelayExitProof(
      managed,
      child,
      folder,
      () => {},
      () => {}
    )

    let closeSettled = false
    const closing = wrapped.close().then((res) => {
      closeSettled = true
      return res
    })
    await removalStarted.promise
    await Promise.resolve()
    expect(closeSettled).toBe(false)
    expect(removed).toBe(false)

    gate.resolve()
    expect(await closing).toEqual({ root: 'exited', tree: 'exited' })
    expect(removed).toBe(true)
    await expect(stat(baseFolder.path)).rejects.toThrow()
  })
})
