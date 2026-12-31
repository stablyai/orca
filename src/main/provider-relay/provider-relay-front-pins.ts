import {
  providerDiagnostic,
  withProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionStartProblem } from '#shared/agent-session/failures/agent-session-start-problem'
import { BoundedMap } from '#shared/collections/bounded-map'
import { ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { withProviderSpawnAbsence } from '../provider-process/provider-executable-missing'
import { traceProviderRelayLaunchFallback } from './provider-relay-capability-fallback'
import {
  providerRelayRefusalCode,
  providerRelayStartProblem,
  startProblemServerLog,
  type ProviderRelayRefusal
} from './provider-relay-refusal'
import type {
  ToolRelayFrontCaller,
  ToolRelayFrontGrant,
  ToolRelayFrontKept
} from '../daemon/protocol/daemon-tool-relay-front-protocol'

/**
 * A launch's daemon start, from its tool front, with what that start must hold for the agent's tools
 * (its grants and shared-tool caller), sent with its spawn.
 */
export type ProviderRelayFrontPin = { daemonInstance: string; kept: ToolRelayFrontKept }

type Pin = {
  chatKey: string
  daemonInstance: string
  grants: Map<string, ToolRelayFrontGrant>
  caller?: ToolRelayFrontCaller
}

/** Names one launch attempt: its spawn token when it has one, else its chat (one launch at a time). */
export type ProviderRelayFrontLaunch = { chatKey: string; spawnToken?: string | undefined }

const keyOf = (launch: ProviderRelayFrontLaunch): string =>
  launch.spawnToken ? `launch:${launch.spawnToken}` : `chat:${launch.chatKey}`

/** The launch's spawn token, as its sealed environment carries it. */
export function providerRelayFrontSpawnToken(
  ...envs: (Readonly<Record<string, string | undefined>> | undefined)[]
): string | undefined {
  for (const env of envs) {
    const token = env?.[ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]
    if (token) {
      return token
    }
  }
  return undefined
}

/**
 * Launches whose tools were handed a daemon start's tool relay front: that start is the only one
 * the agent may run under, so it never holds an address another start's exit could free. Keyed by
 * launch, so two overlapping launches of one chat never take or clear each other's (STA-19403).
 */
const pins = new Map<string, Pin>()
/** Each chat's pinned launches, so a chat-wide refusal reads only its own. */
const pinKeysByChat = new Map<string, Set<string>>()

function dropPin(key: string): void {
  const pin = pins.get(key)
  if (!pin) {
    return
  }
  pins.delete(key)
  const keys = pinKeysByChat.get(pin.chatKey)
  keys?.delete(key)
  if (keys?.size === 0) {
    pinKeysByChat.delete(pin.chatKey)
  }
}

function dropChatPins(chatKey: string): boolean {
  const given = pinKeysByChat.get(chatKey)
  for (const key of given ?? []) {
    dropPin(key)
  }
  return given !== undefined
}

function pinOn(launch: ProviderRelayFrontLaunch, daemonInstance: string): Pin {
  const key = keyOf(launch)
  const pinned = pins.get(key)
  if (pinned?.daemonInstance === daemonInstance) {
    return pinned
  }
  dropPin(key)
  const pin: Pin = { chatKey: launch.chatKey, daemonInstance, grants: new Map() }
  pins.set(key, pin)
  const keys = pinKeysByChat.get(launch.chatKey) ?? new Set<string>()
  keys.add(key)
  pinKeysByChat.set(launch.chatKey, keys)
  return pin
}

/** Whether any launch of the chat was given a daemon start's front (read only). */
export function providerRelayFrontPinned(chatKey: string): boolean {
  return pinKeysByChat.has(chatKey)
}

/**
 * Set (or, with null, clear) at the launch's tool resolution; grants staged for it stay. A bare
 * chat key clears every launch of that chat.
 */
export function pinProviderRelayFront(
  launch: ProviderRelayFrontLaunch | string,
  daemonInstance: string | null
): void {
  if (typeof launch === 'string') {
    if (daemonInstance === null) {
      dropChatPins(launch)
    } else {
      pinOn({ chatKey: launch }, daemonInstance)
    }
  } else if (daemonInstance === null) {
    dropPin(keyOf(launch))
  } else {
    pinOn(launch, daemonInstance)
  }
}

/** A grant the launch's tools carry, for the daemon start whose front they were given. */
export function stageProviderRelayFrontGrant(
  launch: ProviderRelayFrontLaunch,
  daemonInstance: string,
  grant: ToolRelayFrontGrant
): void {
  pinOn(launch, daemonInstance).grants.set(grant.owner, grant)
}

/** The launch's shared-tool caller; false when the launch has no front to keep it with. */
export function stageProviderRelayFrontCaller(
  launch: ProviderRelayFrontLaunch,
  caller: ToolRelayFrontCaller
): boolean {
  const pin = pins.get(keyOf(launch))
  if (!pin) {
    return false
  }
  pin.caller = caller
  return true
}

const asPin = (pin: Pin | undefined): ProviderRelayFrontPin | null =>
  pin
    ? {
        daemonInstance: pin.daemonInstance,
        kept: { grants: [...pin.grants.values()], ...(pin.caller ? { caller: pin.caller } : {}) }
      }
    : null

/**
 * Taken once, by the launch's spawn, its process commit or its end, so no launch keeps one past
 * itself; a reattach-only probe (which never spawns) only reads it.
 */
export function launchProviderRelayFrontPin(
  relay: {
    chatKey: string
    only?: 'spawn' | 'reattach'
    inheritedEnv?: Readonly<Record<string, string | undefined>>
  },
  env: Readonly<Record<string, string | undefined>> | undefined
): ProviderRelayFrontPin | null {
  const { chatKey, only } = relay
  const key = keyOf({ chatKey, spawnToken: providerRelayFrontSpawnToken(env, relay.inheritedEnv) })
  const pinned = asPin(pins.get(key))
  if (only !== 'reattach') {
    dropPin(key)
  }
  return pinned
}

/** The launch is over (started or failed): its pin goes; a legacy chat-wide cleanup removes all. */
export function takeProviderRelayFrontPin(
  launch: ProviderRelayFrontLaunch | string
): string | null {
  if (typeof launch === 'string') {
    const first = pinKeysByChat.get(launch)?.values().next().value
    const pinned = first ? (pins.get(first)?.daemonInstance ?? null) : null
    dropChatPins(launch)
    return pinned
  }
  const key = keyOf(launch)
  const pinned = pins.get(key)?.daemonInstance ?? null
  dropPin(key)
  return pinned
}

/** The daemon start changed between the launch's tools and its spawn; the next send starts afresh. */
export type ProviderRelayNoSpawnReason = 'daemon-pre-spawn-refusal' | 'no-control-socket'

export class ProviderRelayFrontMovedError extends Error {
  constructor(
    readonly chatKey: string,
    readonly startProblem: AgentSessionStartProblem = {
      reason: 'serviceRestarted',
      ...startProblemServerLog()
    },
    readonly noSpawnReason?: ProviderRelayNoSpawnReason
  ) {
    super('agent_tool_front_moved')
    this.name = 'ProviderRelayFrontMovedError'
  }
}

/**
 * Chats whose last launch was given a front but couldn't run under its daemon start; the oldest
 * goes past the cap (its next launch only tries a front again).
 */
const frontRefused = new BoundedMap<string, true>({ maxEntries: 256 })

/** Taken by the chat's next launch (or its close), which gets its tools at the app's own address. */
export function takeProviderRelayFrontRefused(chatKey: string): boolean {
  return frontRefused.delete(chatKey)
}

function refusedFront(
  chatKey: string,
  known?: ProviderRelayRefusal,
  noSpawnReason?: ProviderRelayNoSpawnReason
): Error {
  const refusal = known ?? { code: 'agent not under the background service' }
  if (!known) {
    traceProviderRelayLaunchFallback(refusal.code, noSpawnReason)
  }
  const error = new ProviderRelayFrontMovedError(
    chatKey,
    providerRelayStartProblem(refusal),
    noSpawnReason
  )
  return withProviderSpawnAbsence(
    withProviderDiagnostic(
      error,
      providerDiagnostic(providerRelayRefusalCode(refusal) ?? '', 'log')
    ),
    refusal.absence ?? null
  )
}

/**
 * A launch given a daemon start's front whose agent didn't start under that start (no relay, or a
 * fallback after the pin was taken) never runs: its tools would name an address the start's exit
 * frees. The chat's next launch gets the app's own address.
 */
export function refuseUnrelayedFront<R>(
  relay: { chatKey: string; only?: 'spawn' | 'reattach' },
  front: ProviderRelayFrontPin | null,
  relayed: R | null,
  noSpawnReason?: ProviderRelayNoSpawnReason,
  refusal?: ProviderRelayRefusal
): R | null {
  if (relayed !== null || front === null || relay.only === 'reattach') {
    return relayed
  }
  frontRefused.set(relay.chatKey, true)
  throw refusedFront(relay.chatKey, refusal, noSpawnReason)
}

/** A launch that never relays (a pooled thread) refuses a front any launch of the chat was given. */
export function refuseFrontOutsideRelay(chatKey: string): void {
  if (dropChatPins(chatKey)) {
    frontRefused.set(chatKey, true)
    throw refusedFront(chatKey)
  }
}

/**
 * Refuses a start on another daemon start than the chat's pinned front; `undo` first ends what that
 * start already spawned. Nothing is refused for an unpinned chat or a start that names none.
 */
export async function refuseMovedProviderRelayFront(
  chatKey: string,
  pinned: ProviderRelayFrontPin | null,
  daemonInstance: string | undefined,
  undo?: () => Promise<unknown>
): Promise<void> {
  if (pinned === null || daemonInstance === undefined || daemonInstance === pinned.daemonInstance) {
    return
  }
  await undo?.().catch(() => {})
  traceProviderRelayLaunchFallback('background service restarted')
  throw new ProviderRelayFrontMovedError(chatKey)
}
