import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import { beginProviderRelayQuit } from '../../provider-relay/app-provider-relays'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { acpRelayFloorsBySession } from '../process/acp-relay-turns'
import { AcpSharedServer } from './acp-shared-server'
import { acpSharedServerSpec } from './acp-shared-server-key'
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
          emitStdout(currentSeq + 1, { jsonrpc: '2.0', id: parsed.id, result: {} })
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

afterEach(() => {
  vi.useRealTimers()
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
