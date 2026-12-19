import { answer, RequestLine } from './codex-shared-server-relayed-responder.test-fixture'
import { expect, vi } from 'vitest'
import type * as CodexRelay from '../codex-app-server-relay'
import type { CodexAppServerRelayAs } from '../codex-app-server-relay'
import type { ProviderProcessLaunch } from '../../../provider-process/provider-process-launch'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from '../../../provider-relay/fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import { relayedManagedProcess } from '../../../provider-relay/relayed-managed-process'
import { policyFor, track } from '../../../provider-relay/provider-relay-attached-agents'
import {
  installProviderRelayRoute,
  setProviderRelayRunPlacement
} from '../../../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../../../provider-relay/provider-relay-placed-records'
import {
  providerRelayRoute,
  providerRelayRouteInstalled
} from '../../../provider-relay/provider-relay-route'
import type { AgentSessionRunDaemon } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { INSTANCE } from '../../../native-chat/agent-session-wire/host/testing/provider-relay-kept-run.test-fixture'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { chat, launch, startThread, withKnownVersion } from './codex-shared-server-pool-fixture'

/**
 * Shared Codex servers relayed through a scripted daemon channel: each server is a real
 * `RelayedProviderChild`, and a responder answers the app-server requests it writes.
 * Test files route `openRelayedCodexAppServer` here with
 * `vi.mock('../codex-app-server-relay', async (original) =>
 *   (await import('./codex-shared-server-relayed.test-fixture')).withScriptedRelay(await original()))`.
 */

type Deferred<T> = ReturnType<typeof Promise.withResolvers<T>>

export type ScriptedRelay = {
  child: RelayedProviderChild
  chatKey: string
  channel: ReturnType<typeof fakeProviderRelayChannel>
  /** What a reattach after a dropped stream waits on. */
  connect: Deferred<void>
  /** Armed: acks wait here before the keep's own durability barrier. */
  durable: { hold: Deferred<void> | null; calls: number }
  /** Requests whose method is listed wait for the test to answer or fail their write. */
  heldWrites: Map<string, Deferred<void>>
  /** Methods the responder was asked, in order. */
  requests: string[]
  payloads: { method: string; params?: Record<string, unknown> | undefined }[]
  respond: ((method: string, params: Record<string, unknown>) => unknown) | null
  /** A promise here delays the reply to that request until it settles. */
  replyAfter:
    | ((method: string) => Promise<void | { code: number; message: string }> | undefined)
    | null
  /** Set: the daemon refuses the hand-off request (the stream drop detaches it anyway). */
  detachFails: Error | null
}

const scripted: { relays: ScriptedRelay[]; failOpen: Error | null; recordPlacement: boolean } = {
  relays: [],
  failOpen: null,
  recordPlacement: false
}

export function recordScriptedRelayPlacements(): void {
  scripted.recordPlacement = true
}

export function scriptedRelays(): ScriptedRelay[] {
  return scripted.relays
}

export function failNextScriptedOpen(error: Error): void {
  scripted.failOpen = error
}

async function openScripted(
  actual: typeof CodexRelay,
  relayAs: CodexAppServerRelayAs
): Promise<CodexRelay.OpenedCodexRelay> {
  if (scripted.failOpen) {
    const error = scripted.failOpen
    scripted.failOpen = null
    throw error
  }
  const launch = actual.codexRelayLaunch(relayAs, () => false)
  const prior =
    relayAs.attach &&
    scripted.relays.find((relay) => relay.child.relayId === relayAs.attach?.info.relayId)
  const connect = Promise.withResolvers<void>()
  const durable: ScriptedRelay['durable'] = { hold: null, calls: 0 }
  const heldWrites = new Map<string, Deferred<void>>()
  const answering: { relay: ScriptedRelay | null } = { relay: null }
  const channel = fakeProviderRelayChannel({
    attach: async () => EMPTY_RELAY_ATTACH,
    connect: () => connect.promise,
    detach: async () => {
      if (answering.relay?.detachFails) {
        throw answering.relay.detachFails
      }
      return {}
    },
    write: async (_relayId, data) => {
      for (const line of data.split('\n').filter(Boolean)) {
        const { method } = RequestLine.parse(JSON.parse(line))
        const held = method ? heldWrites.get(method) : undefined
        if (held) {
          await held.promise
        }
        queueMicrotask(
          () => answering.relay && answer(answering.relay, line, scripted.recordPlacement)
        )
      }
      return {}
    }
  })
  const child = new RelayedProviderChild({
    channel: channel.channel,
    relayId: prior?.child.relayId ?? `relay-${scripted.relays.length + 1}`,
    pid: process.pid,
    policy: () => policyFor(launch.markers),
    durable: async (force) => {
      durable.calls += 1
      await durable.hold?.promise
      return (await launch.durable?.(force)) ?? true
    }
  })
  const relay: ScriptedRelay = {
    child,
    chatKey: relayAs.chatKey,
    channel,
    connect,
    durable,
    heldWrites,
    requests: prior?.requests ?? [],
    payloads: prior?.payloads ?? [],
    respond: prior?.respond ?? null,
    replyAfter: prior?.replyAfter ?? null,
    detachFails: null
  }
  answering.relay = relay
  await relay.child.start(0)
  // As the launch's own spawn does: the agent is attached under its chat key, so a hand-off finds it.
  track(relayAs.chatKey, relay.child, launch.markers)
  if (scripted.recordPlacement) {
    setProviderRelayRunPlacement(relayAs.chatKey, {
      kind: 'relayed',
      relayId: relay.child.relayId,
      daemon: { instance: INSTANCE, pid: 7, startedAtMs: 1 }
    })
  }
  if (prior) {
    scripted.relays[scripted.relays.indexOf(prior)] = relay
  } else {
    scripted.relays.push(relay)
  }
  const reattached = prior !== undefined
  return {
    managed: relayedManagedProcess(relay.child),
    child: relay.child,
    reattached,
    connectionRelay: actual.codexConnectionRelay({ child: relay.child, reattached }, false)
  }
}

/** The `codex-app-server-relay` module with its relayed open scripted. */
export function withScriptedRelay(actual: typeof CodexRelay): typeof CodexRelay {
  return {
    ...actual,
    openRelayedCodexAppServer: vi.fn(
      async (_launch: ProviderProcessLaunch, relayAs: CodexAppServerRelayAs) =>
        openScripted(actual, relayAs)
    )
  }
}

/** A pool that runs its servers under the (scripted) daemon, with a test-held process sweep. */
export function relayedPool(sweep: (leaseId: string) => Promise<boolean>): CodexSharedServerPool {
  installProviderRelayRoute({
    current: async () => null,
    all: async () => [],
    appVersion: 'test',
    idleStopMs: () => null
  })
  const pool = new CodexSharedServerPool(
    undefined,
    async (_pid, leaseId) => sweep(leaseId),
    () => undefined
  )
  // Windows normally bypasses the daemon and would launch the fixture's Unix executable.
  if (process.platform === 'win32') {
    Object.defineProperty(pool, 'relaying', { get: providerRelayRouteInstalled })
  }
  return withKnownVersion(pool)
}

/** Lets queued microtasks and immediates run, a bounded number of turns. */
export async function settleTurns(turns = 20): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

export function resetScriptedRelays(): void {
  scripted.relays = []
  scripted.recordPlacement = false
  scripted.failOpen = null
}

export function leaseOf(connection: CodexAppServerConnection): CodexSharedServerLease {
  if (!(connection instanceof CodexSharedServerLease)) {
    throw new Error('a pool connection is its lease')
  }
  return connection
}

function serverOf(lease: CodexSharedServerLease): CodexSharedServer {
  if (!(lease.host instanceof CodexSharedServer)) {
    throw new Error("the lease's host is not a shared server")
  }
  return lease.host
}

/**
 * Chats A and B on one relayed server, with A's run recorded on it in a real host's store. A has
 * a thread and is leaving: its release is past the point where it left the server's leases, held
 * in the process sweep. B leaves too unless `bStays`.
 */
export async function leavingChat(
  options: {
    bStays?: boolean
    /** The daemon start the run is placed under. */
    runDaemon?: AgentSessionRunDaemon
    /** Process identity for the shared server (defaults to the rig's synthetic pid). */
    acquiredProcess?: { pid: number; processStartTimeMs: number | null }
    beforeBLeaves?: () => void
  } = {}
) {
  const sweepA = Promise.withResolvers<boolean>()
  const sweepReached = Promise.withResolvers<void>()
  let leaseA = ''
  const pool = relayedPool(async (leaseId) => {
    if (leaseId !== leaseA) {
      return true
    }
    sweepReached.resolve()
    return sweepA.promise
  })
  const exits = vi.spyOn(CodexSharedServer.prototype, 'exitedWith')
  const connA = leaseOf(
    await pool.open(launch(), chat().handlers, { sessionId: HOST_TEST_SESSION, skillRoots: [] })
  )
  const connB = leaseOf(
    await pool.open(launch(), chat().handlers, { sessionId: 'chat-b', skillRoots: [] })
  )
  await startThread(connA)
  leaseA = connA.id
  setProviderRelayRunPlacement(HOST_TEST_SESSION, {
    kind: 'relayed',
    relayId: 'pool-relay',
    daemon: options.runDaemon ?? { instance: INSTANCE, pid: 7, startedAtMs: 1 },
    workload: leaseA
  })
  // The record is the host's, made outside the route: its attach must not look for kept agents.
  const route = providerRelayRoute()
  installProviderRelayRoute(null)
  const rig = await createQueuedMessageTestRig(
    options.acquiredProcess ? { acquiredProcess: options.acquiredProcess } : {}
  )
  installProviderRelayRoute(route)
  // Chat B has no record here; its own part's end is proven and none of these tests' business.
  const partsEnded: Promise<void>[] = []
  installProviderRelayRecords({
    get: (id) => rig.store.getRecord(id),
    list: () => rig.store.listRecords(),
    endPooledRunPart: (id, part) => {
      const ended =
        id === HOST_TEST_SESSION
          ? rig.store
              .updateRecord(id, { kind: 'pooled-run-part-ended', workload: part })
              .then(() => {})
          : Promise.resolve()
      partsEnded.push(ended)
      return ended
    }
  })
  const leaving = connA.close()
  await sweepReached.promise
  options.beforeBLeaves?.()
  if (!options.bStays) {
    // The last chat here leaving starts the server's idle wait before it goes back to its daemon.
    await connB.close()
  }
  const server = serverOf(connA)
  return {
    relay: scriptedRelays()[0]!,
    server,
    leaseB: connB,
    exits,
    leaseA,
    store: rig.store,
    /** A's release finishes, and any part it ended is written. */
    finishRelease: async () => {
      sweepA.resolve(true)
      await leaving
      await Promise.all(partsEnded)
    },
    placement: () => agentSessionRunPlacement(rig.store.getRecord(HOST_TEST_SESSION)!),
    /** The run is still where its daemon start can answer for it. */
    expectRunKept: () => {
      expect(agentSessionRunPlacement(rig.store.getRecord(HOST_TEST_SESSION)!)).toMatchObject({
        kind: 'relayed',
        workload: leaseA
      })
      expect(server.keep.endedChats.has(HOST_TEST_SESSION)).toBe(false)
    },
    dispose: () => rig.dispose()
  }
}

export type LeavingChat = Awaited<ReturnType<typeof leavingChat>>
