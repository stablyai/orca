import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import {
  beginProviderRelayQuit,
  installProviderRelayRoute,
  takeProviderRelayRunPlacement
} from '../../provider-relay/app-provider-relays'
import { providerRelayChannel } from '../../provider-relay/provider-relay-channel'
import {
  keptProviderRelay,
  rememberKeptProviderRelay
} from '../../provider-relay/provider-relay-launch-inventory'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import {
  ACP_KEPT_TEMP_OWNER_FILE,
  acpKeptTempRoot,
  acpSharedRelayChatKeyForAttempt
} from '../launch/acp-kept-temp-folders'
import { acpRelayFloorsBySession } from '../process/acp-relay-turns'
import { AcpSharedServer } from './acp-shared-server'
import { acpCredentialStoreKey, acpSharedServerSpec } from './acp-shared-server-key'
import { acpSharedRelayAgent, launchRelayedSharedServerProcess } from './acp-shared-server-relay'
import type {
  AcpSharedServerProcess,
  AcpSharedServerRelayedLaunch
} from './acp-shared-server-types'

type WrittenRpc = { method?: string; id?: number; params?: unknown }

function parseWrittenRpc(line: string): WrittenRpc {
  const raw: unknown = JSON.parse(line)
  if (typeof raw !== 'object' || raw === null) {
    return {}
  }
  const rec: Record<string, unknown> = Object.fromEntries(Object.entries(raw))
  return {
    ...(typeof rec.method === 'string' ? { method: rec.method } : {}),
    ...(typeof rec.id === 'number' ? { id: rec.id } : {}),
    ...('params' in rec ? { params: rec.params } : {})
  }
}

type FakeReattachedFixture = {
  server: AcpSharedServer
  written: WrittenRpc[]
  emitStdout: (seq: number, frame: unknown) => void
  releasedOutput: () => number
  closeCalls: () => number
}

async function createReattachedServerFixture(options: {
  sessions: { sid: string; promptId: number; commandName: string }[]
  reattached?: boolean
  failSessionClose?: boolean
}): Promise<FakeReattachedFixture> {
  const reattached = options.reattached ?? true
  let currentSeq = 20
  const stdout = Object.assign(new PassThrough(), {
    relayRecords: {
      claim: () => {},
      taken: () => {},
      uncounted: () => {},
      seq: () => currentSeq
    }
  })
  const stdin = new PassThrough()
  const stderr = new PassThrough()
  const written: WrittenRpc[] = []
  let stdinBuf = ''
  stdin.on('data', (chunk: Buffer) => {
    stdinBuf += chunk.toString('utf8')
    let idx: number
    while ((idx = stdinBuf.indexOf('\n')) !== -1) {
      const line = stdinBuf.slice(0, idx).trim()
      stdinBuf = stdinBuf.slice(idx + 1)
      if (line) {
        const parsed = parseWrittenRpc(line)
        written.push(parsed)
        if (parsed.method === 'session/close' && typeof parsed.id === 'number') {
          if (options.failSessionClose) {
            emitStdout(currentSeq + 1, {
              jsonrpc: '2.0',
              id: parsed.id,
              error: { code: -32000, message: 'close failed' }
            })
          } else {
            emitStdout(currentSeq + 1, { jsonrpc: '2.0', id: parsed.id, result: {} })
          }
        }
      }
    }
  })

  let releaseCount = 0
  let closeCalls = 0
  let rootVerdict: 'live' | 'exited' = 'live'
  let exitStatus: ProviderProcessExit | null = null
  const exitListeners = new Set<(exit: ProviderProcessExit) => void>()

  const keptLines = new Map<number, string>()
  const keptMeta: { seq: number; name: string }[] = []
  const initLine = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {}, close: {} } }
    }
  })
  let seqCursor = 1
  if (reattached) {
    keptLines.set(seqCursor, initLine)
    keptMeta.push({ seq: seqCursor++, name: 'a:initialize' })
    for (const s of options.sessions) {
      const startLine = JSON.stringify({
        jsonrpc: '2.0',
        id: seqCursor,
        result: { sessionId: s.sid }
      })
      keptLines.set(seqCursor, startLine)
      keptMeta.push({ seq: seqCursor++, name: `a:session/new:${s.sid}` })
      const cmdLine = JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: s.sid,
          update: {
            sessionUpdate: 'available_commands_update',
            availableCommands: [{ name: s.commandName, description: s.commandName }]
          }
        }
      })
      keptLines.set(seqCursor, cmdLine)
      keptMeta.push({
        seq: seqCursor++,
        name: `l:"sessionUpdate":"available_commands_update":${s.sid}`
      })
    }
  }

  const pendingReplay: { seq: number; text: string }[] = []
  let outputHeld = reattached
  const emitStdout = (seq: number, frame: unknown): void => {
    const text = `${JSON.stringify(frame)}\n`
    if (outputHeld) {
      pendingReplay.push({ seq, text })
      return
    }
    currentSeq = seq
    stdout.write(text)
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal child stub for warm-reattach unit test.
  const child = Object.assign(new EventEmitter(), {
    pid: 55_123,
    stdin,
    stdout,
    stderr,
    relayId: 'relay-1',
    attachedFrom: 0,
    exited: null,
    initializeLine: reattached ? initLine : null,
    noteOwnerExited: () => {},
    kept: {
      at: (seq: number) => {
        const line = keptLines.get(seq)
        return line ? [line] : []
      },
      drop: () => {}
    },
    releaseOutput: () => {
      releaseCount += 1
      if (!outputHeld) {
        return
      }
      outputHeld = false
      for (const item of pendingReplay.splice(0)) {
        currentSeq = item.seq
        stdout.write(item.text)
      }
    },
    replayAcked: () => false,
    attachResult: reattached
      ? {
          maxClientRequestId: 50,
          kept: keptMeta,
          outstanding: options.sessions.map((s) => ({
            id: s.promptId,
            method: 'session/prompt',
            sessionId: s.sid
          }))
        }
      : null
  }) as unknown as RelayedProviderChild

  const managed: AcpSharedServerProcess = {
    child,
    get rootVerdict() {
      return rootVerdict
    },
    spawnAbsence: null,
    get lastCloseResult() {
      return rootVerdict === 'exited' ? { root: 'exited' as const, tree: 'exited' as const } : null
    },
    get exitStatus() {
      return exitStatus
    },
    stderrTail: () => '',
    onExit: (listener) => {
      if (exitStatus) {
        listener(exitStatus)
      } else {
        exitListeners.add(listener)
      }
    },
    close: async () => {
      closeCalls += 1
      rootVerdict = 'exited'
      exitStatus = { code: 0, signal: null, processless: false }
      exitListeners.forEach((l) => l(exitStatus!))
      exitListeners.clear()
      return { root: 'exited', tree: 'exited' }
    }
  }

  const floors = acpRelayFloorsBySession(false)
  const relayed: AcpSharedServerRelayedLaunch = {
    kind: 'relayed',
    managed,
    child,
    chatKey: 'acp-shared:antigravity:attempt-1',
    reattached,
    floors,
    setDurable: () => {},
    placement: {
      kind: 'relayed',
      relayId: 'relay-1',
      daemon: { instance: 'd-1', pid: process.pid, startedAtMs: 1 }
    },
    adoptOwner: () => {}
  }

  const spec = await acpSharedServerSpec({
    accountKey: 'acct-1',
    launch: { command: '/usr/bin/agy', args: ['acp'], cwd: '/tmp/orca-test', env: {} }
  })
  const server = new AcpSharedServer(spec, {
    clientInfo: { name: 'orca-test', version: '1.0.0' },
    clientCapabilities: {},
    onFreed: () => {},
    managed,
    relayPlacement: relayed.placement,
    relay: relayed
  })
  return {
    server,
    written,
    emitStdout,
    releasedOutput: () => releaseCount,
    closeCalls: () => closeCalls
  }
}

const flushIo = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const tempDirs: string[] = []
afterEach(async () => {
  vi.useRealTimers()
  installProviderRelayRoute(null)
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('acp-shared-server warm reattach', () => {
  it('holds buffered frames and settlements for the second reattaching lease until kept.releaseOutput() after adoptEarlier', async () => {
    const fixture = await createReattachedServerFixture({
      sessions: [
        { sid: 'sA', promptId: 10, commandName: 'cmd-a' },
        { sid: 'sB', promptId: 11, commandName: 'cmd-b' }
      ]
    })
    const keep = fixture.server.keep!

    // 1. Lease A opens, claims sA, starts from kept state, and releases shared stdout.
    const keptA = keep.claimSession('sA')!
    expect(keptA).toBeTruthy()
    const leaseA = fixture.server.attachLease(
      {},
      { sessionId: 'chat-a', kept: keptA, workload: 'w-a', restored: true, claimedSessionId: 'sA' }
    )
    const eventsA: string[] = []
    leaseA.subscribe((ev) => {
      if (ev.kind === 'known') {
        eventsA.push(ev.notification.update.sessionUpdate)
      }
    })
    const startedA = await leaseA.start({ cwd: '/tmp/a', mcpServers: [], sessionId: 'sA' })
    expect(startedA.sessionId).toBe('sA')
    expect(eventsA).toEqual(['available_commands_update'])
    const promptA = keptA.earlierPrompts(1)[0]!.answered()
    keptA.releaseOutput()
    expect(fixture.releasedOutput()).toBe(1)

    // 2. While sB is still unclaimed, chunks for sB arrive on shared stdout and buffer in router.unrouted.
    fixture.emitStdout(21, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sB',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'chunk-1' } }
      }
    })
    await flushIo()

    // 3. Chat B claims sB; another chunk arrives in the claim->bind window (must stay buffered, not dropped).
    const keptB = keep.claimSession('sB')!
    expect(keptB).toBeTruthy()
    fixture.emitStdout(22, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sB',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'chunk-2' } }
      }
    })
    await flushIo()

    const leaseB = fixture.server.attachLease(
      {},
      { sessionId: 'chat-b', kept: keptB, workload: 'w-b', restored: true, claimedSessionId: 'sB' }
    )
    const orderB: string[] = []
    leaseB.subscribe((ev) => {
      if (ev.kind !== 'known') {
        return
      }
      const u = ev.notification.update
      orderB.push(
        u.sessionUpdate === 'agent_message_chunk' && u.content.type === 'text'
          ? `chunk:${u.content.text}`
          : u.sessionUpdate
      )
    })

    // 4. Lease B starts: kept state updates arrive immediately, buffered chunks stay held across resumeReading().
    const startedB = await leaseB.start({ cwd: '/tmp/b', mcpServers: [], sessionId: 'sB' })
    expect(startedB.sessionId).toBe('sB')
    expect(orderB).toEqual(['available_commands_update'])

    // Live settlement arriving while leaseB is bound and heldForKept must also queue behind chunks.
    fixture.emitStdout(23, { jsonrpc: '2.0', id: 11, result: { stopReason: 'end_turn' } })
    await flushIo()
    leaseB.resumeReading()
    expect(orderB).toEqual(['available_commands_update'])

    // 5. adoptEarlier subscribes to the prompt, then keptB.releaseOutput() drains chunks BEFORE settlement.
    const promptB = keptB.earlierPrompts(1)[0]!.answered(() => {
      orderB.push('prompt-settled')
    })
    expect(orderB).toEqual(['available_commands_update'])
    keptB.releaseOutput()
    expect(await promptB).toEqual({ stopReason: 'end_turn' })
    expect(orderB).toEqual([
      'available_commands_update',
      'chunk:chunk-1',
      'chunk:chunk-2',
      'prompt-settled'
    ])

    // Zero session/load, session/resume, or session/new RPCs sent to agy.
    expect(
      fixture.written.filter((m) =>
        ['session/load', 'session/resume', 'session/new'].includes(m.method ?? '')
      )
    ).toEqual([])

    // Handed-off lease close sends no session/close to agy.
    fixture.emitStdout(24, { jsonrpc: '2.0', id: 10, result: { stopReason: 'end_turn' } })
    await promptA
    leaseA.handedOff = true
    await leaseA.close()
    expect(fixture.written.filter((m) => m.method === 'session/close')).toEqual([])
  })

  it('cleans up claimed session on pre-start close, rejects claim-to-bind TTL loss, and drains when lose close fails', async () => {
    vi.useFakeTimers()

    // 1. Claimed lease closed before start() sends session/close, rejects adopted prompt, drops floor.
    const preStart = await createReattachedServerFixture({
      sessions: [
        { sid: 'sA', promptId: 10, commandName: 'cmd-a' },
        { sid: 'sB', promptId: 11, commandName: 'cmd-b' }
      ]
    })
    const keep1 = preStart.server.keep!
    const keptA1 = keep1.claimSession('sA')!
    const leaseA1 = preStart.server.attachLease(
      {},
      { sessionId: 'chat-a', kept: keptA1, workload: 'w-a', restored: true, claimedSessionId: 'sA' }
    )
    await leaseA1.start({ cwd: '/tmp/a', mcpServers: [], sessionId: 'sA' })
    keptA1.releaseOutput()
    const keptB1 = keep1.claimSession('sB')!
    const rejectedB1 = keptB1
      .earlierPrompts(1)[0]!
      .answered()
      .catch((err: unknown) => err)
    const leaseB1 = preStart.server.attachLease(
      {},
      { sessionId: 'chat-b', kept: keptB1, workload: 'w-b', restored: true, claimedSessionId: 'sB' }
    )
    expect(await leaseB1.close()).toBe(true)
    expect(await rejectedB1).toBeInstanceOf(Error)
    expect(preStart.written.some((m) => m.method === 'session/close')).toBe(true)
    expect(keep1.floors.hasActive()).toBe(true) // sA still active
    preStart.emitStdout(25, { jsonrpc: '2.0', id: 10, result: { stopReason: 'end_turn' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(keep1.floors.hasActive()).toBe(false)

    // 2. TTL discard during claim -> bind marks sB lost, closes it, and rejects leaseB.start().
    const midBind = await createReattachedServerFixture({
      sessions: [
        { sid: 'sA', promptId: 10, commandName: 'cmd-a' },
        { sid: 'sB', promptId: 11, commandName: 'cmd-b' }
      ]
    })
    const keep2 = midBind.server.keep!
    const keptA2 = keep2.claimSession('sA')!
    const leaseA2 = midBind.server.attachLease(
      {},
      { sessionId: 'chat-a', kept: keptA2, workload: 'w-a', restored: true, claimedSessionId: 'sA' }
    )
    await leaseA2.start({ cwd: '/tmp/a', mcpServers: [], sessionId: 'sA' })
    keptA2.releaseOutput()
    const keptB2 = keep2.claimSession('sB')!
    const rejectedB2 = keptB2
      .earlierPrompts(1)[0]!
      .answered()
      .catch((err: unknown) => err)
    const leaseB2 = midBind.server.attachLease(
      {},
      { sessionId: 'chat-b', kept: keptB2, workload: 'w-b', restored: true, claimedSessionId: 'sB' }
    )
    midBind.emitStdout(21, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sB',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'expired' } }
      }
    })
    await vi.advanceTimersByTimeAsync(31_000)
    expect(keep2.lost.has('sB')).toBe(true)
    expect(await rejectedB2).toBeInstanceOf(Error)
    await expect(leaseB2.start({ cwd: '/tmp/b', mcpServers: [], sessionId: 'sB' })).rejects.toThrow(
      'agent_kept_running_unrestorable'
    )
    expect(midBind.written.filter((m) => m.method === 'session/close')).toHaveLength(1)
    expect(await leaseB2.close()).toBe(true)

    // 3. Failed session/close in lose(sid) drains the shared server instead of leaving an orphan.
    const failedClose = await createReattachedServerFixture({
      sessions: [
        { sid: 'sA', promptId: 10, commandName: 'cmd-a' },
        { sid: 'sB', promptId: 11, commandName: 'cmd-b' }
      ],
      failSessionClose: true
    })
    const keep3 = failedClose.server.keep!
    const keptA3 = keep3.claimSession('sA')!
    const leaseA3 = failedClose.server.attachLease(
      {},
      { sessionId: 'chat-a', kept: keptA3, workload: 'w-a', restored: true, claimedSessionId: 'sA' }
    )
    await leaseA3.start({ cwd: '/tmp/a', mcpServers: [], sessionId: 'sA' })
    keptA3.releaseOutput()
    void keep3.keptSessions
      .get('sB')!
      .earlierPrompts(1)[0]!
      .answered()
      .catch(() => undefined)
    keep3.lose('sB')
    await vi.advanceTimersByTimeAsync(0)
    expect(failedClose.server.retired).toBe(true)
  })

  it('hands a canceled reattach back via keep() without closing the live relay or leaking placement', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-reattach-cancel-'))
    tempDirs.push(dir)
    const chatKey = acpSharedRelayChatKeyForAttempt('antigravity', 'keep-me')
    const closeCalls: string[] = []
    const detachCalls: string[] = []
    let canceled = false
    const rawClient = {
      isConnected: () => true,
      ensureConnectedWithin: async () => true,
      ensureConnected: async () => {},
      getDaemonIdentity: () => ({
        launchNonce: 'd-cancel',
        pid: process.pid,
        startedAtMs: 1,
        providerRelay: true,
        providerRelayKeep: true,
        protocolVersion: 99,
        appVersion: '1.0.0'
      }),
      onEvent: () => () => {},
      onConnectionClosed: () => () => {},
      request: async (type: string, payload?: Record<string, unknown>) => {
        if (type === 'relayAttach') {
          canceled = true
          return {
            relayId: 'r-keep',
            pid: 7777,
            ackedSeq: 0,
            nextSeq: 1,
            pending: [],
            replayThroughSeq: 0,
            exit: null,
            maxClientRequestId: 0
          }
        }
        if (type === 'relayDetach') {
          detachCalls.push(String(payload?.relayId ?? ''))
          return { detached: true }
        }
        if (type === 'relayClose') {
          closeCalls.push(String(payload?.relayId ?? ''))
          return { closed: true }
        }
        return {}
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal DaemonClient stub for cancel-reattach test.
    const client = rawClient as unknown as DaemonClient
    installProviderRelayRoute({
      current: async () => client,
      all: async () => [client],
      appVersion: '1.0.0',
      idleStopMs: () => null
    })
    const info = {
      relayId: 'r-keep',
      chatKey,
      agent: acpSharedRelayAgent('antigravity'),
      pid: 7777,
      spawnedAtMs: 1,
      attached: false,
      nextSeq: 1,
      ackedSeq: 0,
      pendingCount: 0,
      exit: null
    }
    const keptRelay = { channel: providerRelayChannel(client), info }
    rememberKeptProviderRelay(chatKey, keptRelay)
    const result = await launchRelayedSharedServerProcess({
      launch: { command: '/usr/bin/agy', args: ['acp'], cwd: dir, env: { HOME: dir } },
      dataDirectory: dir,
      agent: 'antigravity',
      credentialStoreKey: dir,
      attach: keptRelay,
      placement: {
        kind: 'relayed',
        relayId: 'r-keep',
        daemon: { instance: 'd-cancel', pid: process.pid, startedAtMs: 1 }
      },
      isCanceled: () => canceled
    })
    expect(result).toEqual({ kind: 'canceled' })
    expect(closeCalls).toEqual([])
    expect(detachCalls).toEqual(['r-keep'])
    expect(keptProviderRelay(chatKey)?.info.relayId).toBe('r-keep')
    expect(takeProviderRelayRunPlacement(chatKey)).toEqual({ kind: 'direct' })

    // Closing a reattached server with an adopted temp folder before releaseOutput() still emits child exit.
    canceled = false
    const launch = { command: '/usr/bin/agy', args: ['acp'], cwd: dir, env: { HOME: dir } }
    const poolKey = createHash('sha256').update(acpCredentialStoreKey(launch, dir)).digest('hex')
    const adoptedDir = join(await acpKeptTempRoot(dir, 'antigravity', poolKey), 'run-keep-me')
    await mkdir(adoptedDir, { recursive: true })
    await writeFile(
      join(adoptedDir, ACP_KEPT_TEMP_OWNER_FILE),
      JSON.stringify({
        version: 1,
        attemptId: 'keep-me',
        agent: 'antigravity',
        relayId: 'r-keep',
        createdAtMs: 1,
        spawnDeadlineAtMs: 100,
        daemon: { instance: 'd-cancel', pid: process.pid, startedAtMs: 1 }
      })
    )
    const attached = await launchRelayedSharedServerProcess({
      launch: { command: '/usr/bin/agy', args: ['acp'], cwd: dir, env: { HOME: dir } },
      dataDirectory: dir,
      agent: 'antigravity',
      credentialStoreKey: dir,
      attach: keptRelay,
      placement: {
        kind: 'relayed',
        relayId: 'r-keep',
        daemon: { instance: 'd-cancel', pid: process.pid, startedAtMs: 1 }
      },
      isCanceled: () => false
    })
    expect(attached.kind).toBe('relayed')
    if (attached.kind === 'relayed') {
      let childExited = false
      attached.child.once('exit', () => {
        childExited = true
      })
      const closed = await attached.managed.close()
      expect(closed).toEqual({ root: 'exited', tree: 'exited' })
      expect(childExited).toBe(true)
      expect(attached.child.exited).not.toBeNull()
    }
  })

  it('closes and marks an unclaimed session lost on unrouted TTL discard, and stops idle servers on quit', async () => {
    vi.useFakeTimers()
    const fixture = await createReattachedServerFixture({
      sessions: [
        { sid: 'sA', promptId: 10, commandName: 'cmd-a' },
        { sid: 'sB', promptId: 11, commandName: 'cmd-b' }
      ]
    })
    const keep = fixture.server.keep!
    const promptB = keep.keptSessions.get('sB')!.earlierPrompts(1)[0]!.answered()
    const rejectedB = promptB.catch((err: unknown) => err)

    // Lease A releases stdout so sB buffers an unrouted frame and arms the 30s TTL sweep.
    const keptA = keep.claimSession('sA')!
    const leaseA = fixture.server.attachLease(
      {},
      { sessionId: 'chat-a', kept: keptA, workload: 'w-a', restored: true, claimedSessionId: 'sA' }
    )
    await leaseA.start({ cwd: '/tmp/a', mcpServers: [], sessionId: 'sA' })
    keptA.releaseOutput()

    fixture.emitStdout(21, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sB',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'lost-b' } }
      }
    })
    await vi.advanceTimersByTimeAsync(31_000)

    expect(keep.lost.has('sB')).toBe(true)
    expect(keep.claimSession('sB')).toBeNull()
    expect(await rejectedB).toBeInstanceOf(Error)
    expect(fixture.written.some((m) => m.method === 'session/close')).toBe(true)

    // Last test in file: idle fresh server on quit must actually stop instead of leaking.
    const idleFixture = await createReattachedServerFixture({ sessions: [], reattached: false })
    beginProviderRelayQuit()
    idleFixture.server.keep!.settleQuit()
    await vi.advanceTimersByTimeAsync(0)
    expect(idleFixture.closeCalls()).toBe(1)
  })
})
