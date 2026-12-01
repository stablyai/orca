import { vi } from 'vitest'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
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
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { withKnownVersion } from './codex-shared-server-pool-fixture'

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
  channel: ReturnType<typeof fakeProviderRelayChannel>
  /** What a reattach after a dropped stream waits on. */
  connect: Deferred<void>
  /** Armed: acks wait here before the keep's own durability barrier. */
  durable: { hold: Deferred<void> | null; calls: number }
  /** Requests whose method is listed wait for the test to answer or fail their write. */
  heldWrites: Map<string, Deferred<void>>
  /** Methods the responder was asked, in order. */
  requests: string[]
  /** A promise here delays the reply to that request until it settles. */
  replyAfter: ((method: string) => Promise<void> | undefined) | null
}

const scripted: { relays: ScriptedRelay[]; failOpen: Error | null } = { relays: [], failOpen: null }

export function scriptedRelays(): ScriptedRelay[] {
  return scripted.relays
}

export function failNextScriptedOpen(error: Error): void {
  scripted.failOpen = error
}

const RequestLine = lazyZodSchema(() =>
  z.object({
    id: z.number().optional(),
    method: z.string().optional(),
    params: z.record(z.string(), z.unknown()).optional()
  })
)

/** The results Codex gives the requests a shared server makes, as `fakeCodex` scripts them. */
function answer(relay: ScriptedRelay, line: string): void {
  const request = RequestLine.parse(JSON.parse(line))
  if (request.id === undefined || request.method === undefined) {
    return
  }
  relay.requests.push(request.method)
  const after = relay.replyAfter?.(request.method)
  const reply = (result: unknown) => {
    const send = () =>
      relay.channel.emit(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
    if (after) {
      void after.then(send)
    } else {
      send()
    }
  }
  if (request.method === 'thread/start') {
    const id = `thread-${relay.requests.length}`
    relay.channel.emit(JSON.stringify({ method: 'thread/started', params: { thread: { id } } }))
    reply({ thread: { id } })
  } else if (request.method === 'thread/resume') {
    reply({ thread: { id: request.params?.threadId } })
  } else if (
    request.method === 'thread/backgroundTerminals/list' ||
    request.method === 'thread/loaded/list'
  ) {
    reply({ data: [], nextCursor: null })
  } else {
    reply({})
  }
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
  const connect = Promise.withResolvers<void>()
  const durable: ScriptedRelay['durable'] = { hold: null, calls: 0 }
  const heldWrites = new Map<string, Deferred<void>>()
  const answering: { relay: ScriptedRelay | null } = { relay: null }
  const channel = fakeProviderRelayChannel({
    attach: async () => EMPTY_RELAY_ATTACH,
    connect: () => connect.promise,
    write: async (_relayId, data) => {
      for (const line of data.split('\n').filter(Boolean)) {
        const { method } = RequestLine.parse(JSON.parse(line))
        const held = method ? heldWrites.get(method) : undefined
        if (held) {
          await held.promise
        }
        queueMicrotask(() => answering.relay && answer(answering.relay, line))
      }
      return {}
    }
  })
  const child = new RelayedProviderChild({
    channel: channel.channel,
    relayId: `relay-${scripted.relays.length + 1}`,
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
    channel,
    connect,
    durable,
    heldWrites,
    requests: [],
    replyAfter: null
  }
  answering.relay = relay
  await relay.child.start(0)
  // As the launch's own spawn does: the agent is attached under its chat key, so a hand-off finds it.
  track(relayAs.chatKey, relay.child, launch.markers)
  scripted.relays.push(relay)
  return {
    managed: relayedManagedProcess(relay.child),
    child: relay.child,
    reattached: false,
    connectionRelay: actual.codexConnectionRelay({ child: relay.child, reattached: false }, false)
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
  return withKnownVersion(
    new CodexSharedServerPool(undefined, async (_pid, leaseId) => sweep(leaseId))
  )
}

/** Lets queued microtasks and immediates run, a bounded number of turns. */
export async function settleTurns(turns = 20): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

export function resetScriptedRelays(): void {
  scripted.relays = []
  scripted.failOpen = null
}
