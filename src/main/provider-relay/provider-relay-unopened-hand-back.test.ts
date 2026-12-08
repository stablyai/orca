import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ManagedProviderProcess } from '../provider-process/managed-provider-process'
import { ProviderRelayHost } from '../daemon/provider-relay/provider-relay-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { CODEX_RELAY_WORK_MARKERS } from '../codex/app-server/codex-app-server-relay'
import {
  forgetProviderRelayRunVerdict,
  installProviderRelayRoute,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  providerRelayRunLiveness,
  type ProviderRelayRunRecord
} from './app-provider-relays'
import { forgetListedProviderRelayChat } from './provider-relay-launch-inventory'
import { policyFor, type ProviderRelayOpenWork } from './provider-relay-detach-policy-for'

// A kept agent this app reattaches but never opens goes back to its daemon exactly as tracked as
// it found it: idle-stoppable again when nothing since the attach could hide a work start, and
// left unarmed (never wrongly stopped) once this attach acked, cut or changed transport.

const INSTANCE = 'daemon-start-unopened'
const MARKERS = CODEX_RELAY_WORK_MARKERS
const turnStarted = '{"method":"turn/started","params":{"threadId":"t1"}}'
const cleanups: (() => Promise<void> | void)[] = []

type Request = { type: string; payload: Record<string, unknown> | undefined }

/** The agent: its stdout is what the test writes; a close ends it. */
function agentProcess() {
  const child = Object.assign(new EventEmitter(), {
    pid: 42_600,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    ready: Promise.resolve()
  })
  const exits: ((exit: { code: number; signal: null; processless: boolean }) => void)[] = []
  let exited = false
  const exit = Promise.withResolvers<void>()
  const close = async () => {
    if (!exited) {
      exited = true
      child.stdout.end()
      child.stderr.end()
      exits.forEach((listener) => listener({ code: 0, signal: null, processless: false }))
      exit.resolve()
    }
    return { root: 'exited' as const, tree: 'exited' as const }
  }
  const managed = {
    child,
    supervised: false,
    processless: false,
    get rootVerdict() {
      return exited ? 'exited' : 'live'
    },
    get rootExitObserved() {
      return exited
    },
    lastCloseResult: null,
    exitStatus: null,
    exitPromise: exit.promise,
    executableMissing: false,
    spawnAbsence: null,
    stderrTail: () => '',
    onExit: (listener: (typeof exits)[number]) => void exits.push(listener),
    terminateTree: close,
    close,
    closeWriter: close
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay uses only these members
  return { managed: managed as unknown as ManagedProviderProcess, stdout: child.stdout }
}

async function harness() {
  const dir = await mkdtemp(join(tmpdir(), 'orca-unopened-hand-back-'))
  const daemonLog: { event: string; fields: Record<string, unknown> }[] = []
  let agent: ReturnType<typeof agentProcess> | null = null
  const host = new ProviderRelayHost({
    runtimeDir: dir,
    appVersion: '1.4.300',
    entryPath: null,
    platform: 'linux',
    daemonInstance: INSTANCE,
    acceptsWork: () => true,
    onLiveCountChanged: () => {},
    log: (event: string, fields?: unknown) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay logs plain field records
      void daemonLog.push({ event, fields: (fields ?? {}) as Record<string, unknown> }),
    prepareDirectory: async () => ({
      directory: dir,
      spawn: () => (agent = agentProcess()).managed,
      reaper: () => ({
        capture: async () => {},
        reap: async () => 'exited',
        treeVerdict: 'exited',
        forcedReapAttempted: false
      })
    })
  })
  const requests: Request[] = []
  const acks = { sent: 0, answered: 0, reject: false }
  const listeners = new Set<(raw: unknown) => void>()
  const closed = new Set<(explicit: boolean) => void>()
  /** Holds the daemon's ack asks for the test to hand on; null passes them at once. */
  let askHold: ((deliver: () => void) => void) | null = null
  const stream = new PassThrough()
  let buffered = ''
  stream.on('data', (chunk: Buffer) => {
    const lines = (buffered + chunk.toString('utf8')).split('\n')
    buffered = lines.pop() ?? ''
    for (const line of lines.filter(Boolean)) {
      const event: unknown = JSON.parse(line)
      const deliver = () => listeners.forEach((listener) => listener(event))
      const ask =
        typeof event === 'object' &&
        event !== null &&
        'event' in event &&
        event.event === 'relayAckWanted'
      void (ask && askHold ? askHold(deliver) : deliver())
    }
  })
  const ack = async (payload: Record<string, unknown> | undefined) => {
    acks.sent += 1
    // A reply lost after the daemon applied the ack: the daemon still moved its cursor.
    const applied = (Array.isArray(payload?.acks) ? payload.acks : [payload]).map(
      (one: Record<string, unknown>) => host.ack('app', one.relayId, one.seq, one.keepFrom, one)
    )
    if (acks.reject) {
      throw new Error('relayAck timed out')
    }
    acks.answered += 1
    return Array.isArray(payload?.acks) ? { results: applied } : applied[0]
  }
  const client = {
    connectedListeners: new Set<() => void>(),
    isConnected: () => true,
    ensureConnected: async () => {},
    ensureConnectedWithin: async () => {},
    getAuthenticatedConnectionGeneration: () => 1,
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayKeep: true,
      pid: process.pid,
      startedAtMs: 1,
      launchNonce: INSTANCE
    }),
    onEvent: (listener: (raw: unknown) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onConnectionClosed: (listener: (explicit: boolean) => void) => {
      closed.add(listener)
      return () => closed.delete(listener)
    },
    onDisconnected: () => () => {},
    request: async (type: string, payload?: Record<string, unknown>) => {
      requests.push({ type, payload })
      const p = payload ?? {}
      switch (type) {
        case 'relayAttach':
          return host.attach('app', { socket: stream }, p.relayId, p.fromSeq, p.policy, p.kept)
        case 'relayAck':
        case 'relayAcks':
          return ack(payload)
        case 'relayDetach':
          await host.detach('app', p.relayId, p.policy)
          return {}
        case 'relayClose':
          return { closed: await host.close(p.relayId, p.grace) }
        case 'relayList':
          return { ...host.list(), daemonInstance: INSTANCE, closesFinishedRelays: true }
        default:
          return {}
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: implements the DaemonClient surface the relay channel uses
  const daemon = client as unknown as DaemonClient
  let idleStopMs: number | null = null
  installProviderRelayRoute({
    appVersion: '1.4.300',
    idleStopMs: () => idleStopMs,
    current: async () => daemon,
    all: async () => [daemon]
  })
  cleanups.push(async () => {
    await host.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  return {
    host,
    daemon,
    requests,
    acks,
    daemonLog,
    agentOut: () => agent!.stdout,
    setIdleStop: (ms: number | null) => void (idleStopMs = ms),
    holdAsks: (hold: typeof askHold) => void (askHold = hold),
    dropStream: () => closed.forEach((listener) => listener(false))
  }
}

const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function record(chatKey: string, relayId: string): ProviderRelayRunRecord {
  const agent = { hostId: LOCAL_EXECUTION_HOST_ID, pid: 42_600, processStartTimeMs: 1 }
  return {
    sessionId: chatKey,
    provider: 'codex',
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: {
      fence: 1,
      kind: 'relayed',
      relayId,
      daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 },
      agent: { ...agent, spawnToken: 'tok' }
    }
  }
}

/** A chat's agent its last app handed to the daemon at quit with `open`, then reattached unopened. */
async function reattachedKeptAgent(
  h: Awaited<ReturnType<typeof harness>>,
  open: ProviderRelayOpenWork
) {
  const chatKey = `chat-unopened-${Date.now()}-${Math.random()}`
  const spawned = await h.host.spawn(
    {
      command: '/usr/bin/codex',
      args: [],
      cwd: tmpdir(),
      env: {},
      ownerExecutable: '/usr/local/bin/orca-provider-exec'
    },
    chatKey,
    undefined,
    MARKERS.agent
  )
  if (!('relayId' in spawned)) {
    throw new Error('expected a relay')
  }
  const { relayId } = spawned
  // The last app's quit: attached, then handed off saying what was open.
  await h.daemon.request('relayAttach', { relayId, fromSeq: 0, policy: policyFor(MARKERS) })
  await h.daemon.request('relayDetach', { relayId, policy: policyFor(MARKERS, open) })
  const run = record(chatKey, relayId)
  installProviderRelayRunGate((key) =>
    key === chatKey ? providerRelayRunLiveness(run, { fresh: true }) : Promise.resolve('gone')
  )
  cleanups.push(() => {
    forgetListedProviderRelayChat(chatKey)
    forgetProviderRelayRunVerdict(chatKey)
  })
  const reattach = async () => {
    expect(await providerRelayRunLiveness(run, { fresh: true })).toBe('kept')
    const relayed = await launchRelayedProviderProcess(
      { command: '/usr/bin/codex', args: [], cwd: tmpdir() },
      // Codex holds a reattach's output until its chat opens; only its own answers pass.
      { chatKey, markers: MARKERS, passWhileHeld: () => false }
    )
    expect(relayed?.reattached).toBe(true)
    return relayed!
  }
  const first = await reattach()
  h.requests.length = 0
  h.daemonLog.length = 0
  return { relayId, first, reattach, run }
}

const detachOpen = (h: Awaited<ReturnType<typeof harness>>) =>
  h.requests
    .filter(({ type }) => type === 'relayDetach')
    .map(({ payload }) => {
      const policy = payload?.policy
      return typeof policy === 'object' && policy !== null && 'open' in policy ? policy.open : null
    })

const detachedArmed = (h: Awaited<ReturnType<typeof harness>>) =>
  h.daemonLog.filter(({ event }) => event === 'relay-detached').map(({ fields }) => fields.armed)

const live = (h: Awaited<ReturnType<typeof harness>>, relayId: string) =>
  h.host.list([relayId]).relays.find((relay) => relay.relayId === relayId)?.exit === null

afterEach(async () => {
  installProviderRelayRunGate(null)
  installProviderRelayRoute(null)
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

describe.skipIf(process.platform === 'win32')('an unopened reattach handed back', () => {
  it('restores the work its daemon tracked, so the next attach is handed it again', async () => {
    const h = await harness()
    const open = { turn: [['t1']] }
    const kept = await reattachedKeptAgent(h, open)
    expect(kept.first.child.attachResult?.openWorkTracked).toBe(true)
    await kept.first.keep!()
    expect(h.acks.sent).toBe(0)
    expect(detachOpen(h)).toEqual([open])
    expect(detachedArmed(h)).toEqual([true])
    const next = await kept.reattach()
    expect(next.child.attachResult).toMatchObject({ openWorkTracked: true, openWork: open })
  })

  it('lets the daemon idle-stop a quiet agent it had tracked as idle', async () => {
    const h = await harness()
    const kept = await reattachedKeptAgent(h, { turn: [] })
    // The idle window starts with the hand-back, not before it.
    h.setIdleStop(50)
    await kept.first.keep!()
    expect(h.acks.sent).toBe(0)
    await vi.waitFor(() => expect(live(h, kept.relayId)).toBe(false), { timeout: 5_000 })
  })

  it('leaves it unarmed once a forced ack covered a held work start', async () => {
    const h = await harness()
    const kept = await reattachedKeptAgent(h, { turn: [] })
    h.agentOut().write(`${turnStarted}\n`)
    await settle()
    expect(h.acks.sent).toBe(0)
    // Past the daemon's memory cap it asks the app to ack what it holds.
    h.agentOut().write(
      `${JSON.stringify({ method: 'filler', params: { pad: 'x'.repeat(1_200_000) } })}\n`
    )
    await vi.waitFor(() => expect(h.acks.sent).toBeGreaterThan(0), { timeout: 10_000 })
    h.setIdleStop(50)
    await kept.first.keep!()
    expect(detachOpen(h)).toEqual([null])
    expect(detachedArmed(h)).toEqual([false])
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(live(h, kept.relayId)).toBe(true)
  })

  it('counts an ack the daemon applied even when its reply failed', async () => {
    const h = await harness()
    const kept = await reattachedKeptAgent(h, { turn: [] })
    h.acks.reject = true
    h.agentOut().write(`${turnStarted}\n`)
    h.agentOut().write(
      `${JSON.stringify({ method: 'filler', params: { pad: 'x'.repeat(1_200_000) } })}\n`
    )
    await vi.waitFor(() => expect(h.acks.sent).toBeGreaterThan(0), { timeout: 10_000 })
    h.setIdleStop(50)
    await kept.first.keep!()
    expect(h.acks.answered).toBe(0)
    expect(detachOpen(h)).toEqual([null])
    expect(detachedArmed(h)).toEqual([false])
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(live(h, kept.relayId)).toBe(true)
  })

  it('counts an ack first sent by the hand-off flush itself', async () => {
    const h = await harness()
    const kept = await reattachedKeptAgent(h, { turn: [] })
    let keeping: Promise<void> | null = null
    // The ask is handed on and the hand-back starts in the same turn, before its ack is sent.
    h.holdAsks((deliver) => {
      h.holdAsks(null)
      deliver()
      keeping = kept.first.keep!()
    })
    h.agentOut().write(`${turnStarted}\n`)
    h.agentOut().write(
      `${JSON.stringify({ method: 'filler', params: { pad: 'x'.repeat(1_200_000) } })}\n`
    )
    await vi.waitFor(() => expect(keeping).not.toBeNull(), { timeout: 10_000 })
    expect(h.acks.sent).toBe(0)
    await keeping
    expect(h.acks.sent).toBeGreaterThan(0)
    expect(detachOpen(h)).toEqual([null])
    expect(detachedArmed(h)).toEqual([false])
  })

  it('leaves it unarmed after its daemon stream was replaced', async () => {
    const h = await harness()
    const kept = await reattachedKeptAgent(h, { turn: [['t1']] })
    h.dropStream()
    await vi.waitFor(() =>
      expect(h.requests.filter(({ type }) => type === 'relayAttach')).toHaveLength(1)
    )
    await settle()
    await kept.first.keep!()
    expect(h.acks.sent).toBe(0)
    expect(detachOpen(h)).toEqual([null])
  })
})
