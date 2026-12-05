import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRelayInfo } from '../../daemon/protocol/daemon-provider-relay-protocol'
import type { DaemonClient } from '../../daemon/transport/client/daemon-client'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import type { AcpSessionEvent } from '../protocol/acp-session-events'
import { ACP_KEPT_SERVER_STATE_FILE } from './acp-shared-server-keep-state'
import { antigravityRelayOwnershipEnabled } from './acp-shared-server-start'

vi.mock('../../daemon/executable-host/macos/daemon-mac-code-identity', () => ({
  inspectMacProcessCodeIdentity: async () => ({ identity: 'resolved' })
}))
vi.mock(import('../../provider-relay/provider-relay-exit-probes'), async (importOriginal) => ({
  ...(await importOriginal()),
  provenGone: async () => false
}))

const tempDirs: string[] = []
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function readStringMap(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {}
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') {
      out[k] = v
    }
  }
  return out
}

function readChunkText(event: AcpSessionEvent): string | null {
  if (
    event.kind === 'known' &&
    event.notification.update.sessionUpdate === 'agent_message_chunk' &&
    event.notification.update.content.type === 'text'
  ) {
    return event.notification.update.content.text
  }
  return null
}

type WireHandler = (msg: Record<string, unknown>, emit: (obj: unknown) => void) => void

function createReattachRelayDaemon(onWrite: WireHandler) {
  const instance = 'daemon-reattach-1'
  const eventListeners = new Set<(event: unknown) => void>()
  const relays = new Map<string, ProviderRelayInfo>()
  const spool = new Map<string, { seq: number; line: string }[]>()
  const initLine = new Map<string, string>()
  const envByRelay = new Map<string, Record<string, string>>()
  const closeCalls: string[] = []
  const detachCalls: string[] = []
  const spawnCalls: string[] = []
  const written: Record<string, unknown>[] = []
  let maxClientId = 0
  let nextRelay = 1

  const emitEvent = (event: unknown) => eventListeners.forEach((l) => l(event))

  const pushLine = (relayId: string, obj: Record<string, unknown>): number => {
    const info = relays.get(relayId)!
    const seq = info.nextSeq++
    const line = JSON.stringify(obj)
    const result = isRecord(obj.result) ? obj.result : null
    if (
      !initLine.has(relayId) &&
      typeof obj.id === 'number' &&
      result?.protocolVersion !== undefined
    ) {
      initLine.set(relayId, line)
    }
    const list = spool.get(relayId) ?? []
    list.push({ seq, line })
    spool.set(relayId, list)
    if (info.attached) {
      emitEvent({ type: 'event', event: 'relayData', sessionId: relayId, payload: { seq, line } })
    }
    return seq
  }

  const rawClient = {
    connectedListeners: new Set<() => void>(),
    isConnected: () => true,
    ensureConnectedWithin: async () => true,
    ensureConnected: async () => {},
    getDaemonIdentity: () => ({
      launchNonce: instance,
      pid: process.pid,
      startedAtMs: 1_000,
      providerRelay: true,
      providerRelayKeep: true,
      protocolVersion: 99,
      appVersion: '1.0.0'
    }),
    onEvent: (listener: (event: unknown) => void) => {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    onConnectionClosed: () => () => {},
    request: async (method: string, payload?: Record<string, unknown>) => {
      if (method === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (method === 'relayList') {
        const relayIds = Array.isArray(payload?.relayIds) ? payload.relayIds : undefined
        const list = [...relays.values()].filter(
          (entry) => !relayIds || relayIds.includes(entry.relayId)
        )
        return {
          daemonInstance: instance,
          listsChats: true,
          spawnFencedThroughMs: 100_000,
          relays: list.map((entry) => ({ ...entry }))
        }
      }
      if (method === 'relaySpawn') {
        const relayId = `relay-${nextRelay++}`
        const chatKey = String(payload?.chatKey ?? '')
        const spec = isRecord(payload?.spec) ? payload.spec : null
        spawnCalls.push(chatKey)
        envByRelay.set(relayId, readStringMap(spec?.env))
        const info: ProviderRelayInfo = {
          relayId,
          chatKey,
          agent: String(payload?.agent ?? 'acp-shared:antigravity'),
          pid: 55_000 + nextRelay,
          spawnedAtMs: 2_000,
          attached: false,
          nextSeq: 1,
          ackedSeq: 0,
          pendingCount: 0,
          exit: null
        }
        relays.set(relayId, info)
        spool.set(relayId, [])
        return { relayId, pid: info.pid, daemonInstance: instance, releaseUsersRecorded: true }
      }
      if (method === 'relayAttach') {
        const relayId = String(payload?.relayId ?? '')
        const fromSeq = Number(payload?.fromSeq ?? 0)
        const info = relays.get(relayId)!
        info.attached = true
        const cachedInit = initLine.get(relayId)
        queueMicrotask(() => {
          if (cachedInit) {
            emitEvent({
              type: 'event',
              event: 'relayInitialize',
              sessionId: relayId,
              payload: { seq: 0, line: cachedInit }
            })
          }
          for (const entry of spool.get(relayId) ?? []) {
            if (entry.seq > fromSeq) {
              emitEvent({
                type: 'event',
                event: 'relayData',
                sessionId: relayId,
                payload: { seq: entry.seq, line: entry.line }
              })
            }
          }
        })
        return {
          relayId,
          pid: info.pid ?? 55_001,
          ackedSeq: info.ackedSeq,
          nextSeq: info.nextSeq,
          replayThroughSeq: info.nextSeq - 1,
          maxClientRequestId: maxClientId,
          hasInitialize: Boolean(cachedInit),
          pending: [],
          outstanding: [],
          exit: info.exit
        }
      }
      if (method === 'relayWrite') {
        const relayId = String(payload?.relayId ?? '')
        const data = String(payload?.data ?? '')
        for (const raw of data.split('\n').filter(Boolean)) {
          const parsed: unknown = JSON.parse(raw)
          if (!isRecord(parsed)) {
            continue
          }
          if (typeof parsed.id === 'number' && parsed.id > maxClientId) {
            maxClientId = parsed.id
          }
          written.push(parsed)
          onWrite(parsed, (reply) => {
            if (isRecord(reply)) {
              pushLine(relayId, reply)
            }
          })
        }
        return {}
      }
      if (method === 'relayAck') {
        const relayId = String(payload?.relayId ?? '')
        const info = relays.get(relayId)
        if (info) {
          const keepFrom = typeof payload?.keepFrom === 'number' ? payload.keepFrom : undefined
          const seq = Number(payload?.seq ?? 0)
          info.ackedSeq = keepFrom !== undefined ? Math.max(0, keepFrom - 1) : seq
        }
        return { ackedThrough: info?.ackedSeq ?? 0 }
      }
      if (method === 'relayDetach') {
        const relayId = String(payload?.relayId ?? '')
        detachCalls.push(relayId)
        const info = relays.get(relayId)
        if (info) {
          info.attached = false
        }
        return {}
      }
      if (method === 'relayClose') {
        const relayId = String(payload?.relayId ?? '')
        closeCalls.push(relayId)
        const info = relays.get(relayId)
        if (info) {
          info.attached = false
          info.exit = { code: 0, signal: null }
          relays.delete(relayId)
          emitEvent({
            type: 'event',
            event: 'relayExit',
            sessionId: relayId,
            payload: { code: 0, signal: null }
          })
        }
        return { closed: true }
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake DaemonClient double in unit test
  const client = rawClient as unknown as DaemonClient

  return {
    client,
    relays,
    envByRelay,
    closeCalls,
    detachCalls,
    spawnCalls,
    written,
    pushLine,
    emitExit: (relayId: string, code: number | null = 1) => {
      const info = relays.get(relayId)
      if (info) {
        info.exit = { code, signal: null }
        relays.delete(relayId)
      }
      emitEvent({
        type: 'event',
        event: 'relayExit',
        sessionId: relayId,
        payload: { code, signal: null }
      })
    }
  }
}

function makeRecord(
  sessionId: string,
  placement: Record<string, unknown>,
  pid: number
): AgentSessionRecord {
  const owner = {
    hostId: LOCAL_EXECUTION_HOST_ID,
    pid,
    processStartTimeMs: null,
    spawnToken: `tok-${sessionId}`
  }
  const raw = {
    sessionId,
    provider: 'antigravity',
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: { fence: 1, ...placement, agent: owner },
    lease: { ownerProcess: owner }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AgentSessionRecord for relay liveness gate
  return raw as unknown as AgentSessionRecord
}

async function bootFreshApp(
  daemon: ReturnType<typeof createReattachRelayDaemon>,
  records: Map<string, AgentSessionRecord>
) {
  vi.resetModules()
  const relays = await import('../../provider-relay/app-provider-relays')
  const placed = await import('../../provider-relay/provider-relay-placed-records')
  const poolMod = await import('./acp-shared-server-pool')
  const errorsMod = await import(
    '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
  )
  relays.installProviderRelayRoute({
    current: async () => daemon.client,
    all: async () => [daemon.client],
    appVersion: '1.0.0',
    idleStopMs: () => 600_000
  })
  relays.installProviderRelayDurability(async () => true)
  placed.installProviderRelayRecords({
    get: (id) => records.get(id) ?? null,
    list: () => [...records.values()]
  })
  relays.installProviderRelayRunGate((id) => {
    const rec = records.get(id)
    return rec ? relays.providerRelayRunLiveness(rec, { fresh: true }) : Promise.resolve('gone')
  })
  return { relays, placed, poolMod, errorsMod }
}

afterEach(async () => {
  vi.resetModules()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('Antigravity shared-server warm reattach and default enablement', () => {
  it('enables relayOwnership by default for Antigravity without E2E env gates', () => {
    expect(antigravityRelayOwnershipEnabled('antigravity')).toBe(true)
    expect(antigravityRelayOwnershipEnabled('claude')).toBe(false)
  })

  it('keeps two chats mid-turn across quit handoff and warm reattach with overlapping steering prompts and FIFO buffering', async () => {
    const dataDirectory = await makeTempDir('orca-reattach-data-')
    const home = await makeTempDir('orca-reattach-home-')
    let nextSession = 1
    const promptIds = new Map<string, number>()

    const daemon = createReattachRelayDaemon((msg, emit) => {
      const id = msg.id
      const method = msg.method
      if (method === 'initialize') {
        emit({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: ACP_PROTOCOL_VERSION,
            authMethods: [{ id: 'oauth', name: 'OAuth' }]
          }
        })
      } else if (method === 'authenticate') {
        emit({ jsonrpc: '2.0', id, result: {} })
      } else if (method === 'session/new') {
        emit({ jsonrpc: '2.0', id, result: { sessionId: `ps-${nextSession++}` } })
      } else if (method === 'session/prompt' && isRecord(msg.params)) {
        const promptList = Array.isArray(msg.params.prompt) ? msg.params.prompt : []
        const first = isRecord(promptList[0]) ? promptList[0] : null
        const tag = typeof first?.text === 'string' ? first.text : ''
        promptIds.set(tag, Number(id))
        emit({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: msg.params.sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: `pre:${tag}` }
            }
          }
        })
      }
    })

    const app1 = await bootFreshApp(daemon, new Map())
    const pool1 = new app1.poolMod.AcpSharedServerPool({ relayOwnership: true })
    const makeInput = (sessionId: string) => ({
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      sessionId,
      dataDirectory,
      agent: 'antigravity',
      privateTempDirectory: true,
      clientInfo: { name: 'orca', version: '1.0.0' },
      clientCapabilities: {},
      options: { concurrentPrompts: true }
    })

    const leaseA1 = await pool1.open(makeInput('chat-a'))
    const leaseB1 = await pool1.open(makeInput('chat-b'))
    expect(daemon.spawnCalls).toHaveLength(1)

    const placeA = app1.relays.takeProviderRelayRunPlacement('chat-a')
    const placeB = app1.relays.takeProviderRelayRunPlacement('chat-b')
    expect(placeA.kind).toBe('relayed')
    expect(placeB.kind).toBe('relayed')
    const relayId = placeA.kind === 'relayed' ? placeA.relayId : ''

    await leaseA1.initialize()
    await leaseA1.authenticate('oauth')
    const startedA = await leaseA1.start({ cwd: home, mcpServers: [] })
    const startedB = await leaseB1.start({ cwd: home, mcpServers: [] })

    const pA1 = leaseA1.prompt([{ type: 'text', text: 'a1' }], undefined, undefined, undefined, {
      clientMessageId: 'msg-a1'
    })
    const pA2 = leaseA1.prompt([{ type: 'text', text: 'a2' }], undefined, undefined, undefined, {
      clientMessageId: 'msg-a2'
    })
    const pB1 = leaseB1.prompt([{ type: 'text', text: 'b1' }], undefined, undefined, undefined, {
      clientMessageId: 'msg-b1'
    })
    void pA1.catch(() => {})
    void pA2.catch(() => {})
    void pB1.catch(() => {})
    await vi.waitFor(() => {
      expect(promptIds.size).toBe(3)
    })

    app1.relays.beginProviderRelayQuit()
    await app1.relays.detachProviderRelayForQuit('chat-a', {})
    await app1.relays.detachProviderRelayForQuit('chat-b', {})
    await pool1.closeAll()
    await app1.relays.providerRelayDetachesSettled(Promise.resolve())

    expect(daemon.closeCalls).toEqual([])
    expect(daemon.detachCalls).toEqual([relayId])
    expect(daemon.written.some((m) => m.method === 'session/close')).toBe(false)

    const pid = daemon.relays.get(relayId)?.pid ?? 0
    const records = new Map<string, AgentSessionRecord>([
      ['chat-a', makeRecord('chat-a', placeA, pid)],
      ['chat-b', makeRecord('chat-b', placeB, pid)]
    ])
    const app2 = await bootFreshApp(daemon, records)
    await app2.relays.listProviderRelaysAtLaunch()

    daemon.pushLine(relayId, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: startedA.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'post:a1' }
        }
      }
    })
    daemon.pushLine(relayId, {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: startedB.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'post:b1' }
        }
      }
    })
    daemon.pushLine(relayId, {
      jsonrpc: '2.0',
      id: promptIds.get('a1'),
      result: { stopReason: 'end_turn' }
    })
    daemon.pushLine(relayId, {
      jsonrpc: '2.0',
      id: promptIds.get('a2'),
      result: { stopReason: 'end_turn' }
    })
    daemon.pushLine(relayId, {
      jsonrpc: '2.0',
      id: promptIds.get('b1'),
      result: { stopReason: 'end_turn' }
    })

    const writtenBeforeReattach = daemon.written.length
    const pool2 = new app2.poolMod.AcpSharedServerPool({ relayOwnership: true })

    const aChunks: string[] = []
    const leaseA2 = await pool2.open(makeInput('chat-a'))
    leaseA2.subscribe((event) => {
      const text = readChunkText(event)
      if (text) {
        aChunks.push(text)
      }
    })
    expect(daemon.spawnCalls).toHaveLength(1)
    expect(leaseA2.kept).not.toBeNull()
    expect(leaseA2.relayId).toBe(relayId)

    await leaseA2.initialize()
    await leaseA2.authenticate('oauth')
    await leaseA2.start({ cwd: home, mcpServers: [], sessionId: startedA.sessionId })
    expect(daemon.written.length).toBe(writtenBeforeReattach)

    const adoptedA = leaseA2.kept!.earlierPrompts!()
    expect(adoptedA.map((p) => p.clientMessageId)).toEqual(['msg-a1', 'msg-a2'])
    const a1Done = adoptedA[0].answered()
    const a2Done = adoptedA[1].answered()
    leaseA2.kept!.releaseOutput()

    expect(await a1Done).toEqual({ stopReason: 'end_turn' })
    expect(await a2Done).toEqual({ stopReason: 'end_turn' })
    expect(aChunks).toContain('post:a1')

    const bChunks: string[] = []
    const leaseB2 = await pool2.open(makeInput('chat-b'))
    leaseB2.subscribe((event) => {
      const text = readChunkText(event)
      if (text) {
        bChunks.push(text)
      }
    })
    expect(daemon.spawnCalls).toHaveLength(1)
    expect(leaseB2.kept).not.toBeNull()
    await leaseB2.start({ cwd: home, mcpServers: [], sessionId: startedB.sessionId })
    const adoptedB = leaseB2.kept!.earlierPrompts!()
    expect(adoptedB.map((p) => p.clientMessageId)).toEqual(['msg-b1'])
    const b1Done = adoptedB[0].answered()
    leaseB2.kept!.releaseOutput()

    expect(await b1Done).toEqual({ stopReason: 'end_turn' })
    expect(bChunks).toContain('post:b1')

    daemon.emitExit(relayId, 137)
    await vi.waitFor(() => {
      expect(leaseA2.exited).toBe(true)
      expect(leaseB2.exited).toBe(true)
    })

    await pool2.closeAll()
  })

  it('rejects corrupt kept state as unrestorable and enforces keptOnly when gone', async () => {
    const dataDirectory = await makeTempDir('orca-corrupt-data-')
    const home = await makeTempDir('orca-corrupt-home-')
    const daemon = createReattachRelayDaemon((msg, emit) => {
      if (msg.method === 'initialize') {
        emit({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: ACP_PROTOCOL_VERSION } })
      } else if (msg.method === 'session/new') {
        emit({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'ps-corrupt' } })
      }
    })

    const app1 = await bootFreshApp(daemon, new Map())
    const pool1 = new app1.poolMod.AcpSharedServerPool({ relayOwnership: true })
    const input = {
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      sessionId: 'chat-corrupt',
      dataDirectory,
      agent: 'antigravity',
      privateTempDirectory: true,
      clientInfo: { name: 'orca', version: '1.0.0' },
      clientCapabilities: {},
      options: {}
    }

    await expect(pool1.open({ ...input, keptOnly: true })).rejects.toBeInstanceOf(
      app1.errorsMod.AgentSessionPreSpawnError
    )

    const lease1 = await pool1.open(input)
    const place = app1.relays.takeProviderRelayRunPlacement('chat-corrupt')
    expect(place.kind).toBe('relayed')
    const relayId = place.kind === 'relayed' ? place.relayId : ''
    await lease1.start({ cwd: home, mcpServers: [] })

    app1.relays.beginProviderRelayQuit()
    await app1.relays.detachProviderRelayForQuit('chat-corrupt', {})
    await pool1.closeAll()
    await app1.relays.providerRelayDetachesSettled(Promise.resolve())

    const tmpDir = daemon.envByRelay.get(relayId)?.TMPDIR
    expect(tmpDir).toBeTruthy()
    await writeFile(join(tmpDir!, ACP_KEPT_SERVER_STATE_FILE), '{corrupt', 'utf8')

    const pid = daemon.relays.get(relayId)?.pid ?? 0
    const records = new Map<string, AgentSessionRecord>([
      ['chat-corrupt', makeRecord('chat-corrupt', place, pid)]
    ])
    const app2 = await bootFreshApp(daemon, records)
    await app2.relays.listProviderRelaysAtLaunch()

    const pool2 = new app2.poolMod.AcpSharedServerPool({ relayOwnership: true })
    await expect(pool2.open(input)).rejects.toBeInstanceOf(
      app2.errorsMod.AgentSessionPreSpawnError
    )
    expect(daemon.closeCalls).toContain(relayId)
    await pool2.closeAll()
  })
})
