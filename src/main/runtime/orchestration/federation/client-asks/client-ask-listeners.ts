// Which paired computers are taking asks from this Orca's agents right now. A computer listens from
// its first pull in a session until a pull's caller goes away or it leaves; an answered pull keeps it,
// since it pulls again at once, and a server restart starts with none. A computer seen within the last
// minute is live: both `orca bot list` and `send --on-client` use the same live-listener rule, so one
// that crashed or lost its network between pulls stops showing, never hides or blocks a live one, and
// fails fast as offline before anything is queued.
import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import type { BotRosterClient } from '../../../../../shared/bot-roster'
import { toSafeDisplayLine } from '../../../../../shared/text/display-text-safety'
import { systemPowerGeneration } from '../../../../power/system-power-lifecycle'
import type { PeerMailClientAsksPull } from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { clientAskCallerBotId } from './client-ask-root-session'

export type ClientAskListener = {
  deviceId: string
  installationId: string
  name: string
  /** The pairing fingerprint this Orca keys the computer's conversations by. */
  fingerprint: string
  session: string
  /** A teammate's computer pulls once per agent shared with it: the agent this pull's share is of. */
  sharedBotId?: string
  /** Its agents it said a person always lets this Orca's agents ask, as of its latest pull. */
  bots: { id: string; name: string }[]
  /** It allows more than it could name. */
  moreBots?: true
  /** When a pull of its last started or was answered, on `monotonicNow`'s clock. */
  seenAt: number
  /** `systemPowerGeneration()` then: a suspend or resume since means it hasn't been seen awake since. */
  powerGeneration: number
  /** The pull that put this here: only it may end or refresh it, since one session's pulls overlap
   *  across a reconnect. */
  pullId: number
  /** True while that pull is open on this server (cleared when it ends; an abort removes the entry). */
  inFlight: boolean
}

export type ClientAskPull = {
  key: string
  session: string
  powerGeneration: number
  pullId: number
}

// Each started pull's identity, so an older pull of the same session ending late never touches the
// state a newer one installed.
let lastPullId = 0

/** How recently a computer must have pulled for `orca bot list` to show it: over twice the longest
 *  pull's wait, so one pulling steadily is never missed between pulls. */
export const CLIENT_ROSTER_LIVE_MS = 60_000

/** The most installations one paired device keeps listening at once; its least recently seen goes
 *  first. A real computer has one, a few copies at most, so a device naming more can't grow this. */
export const CLIENT_INSTALLATIONS_PER_DEVICE = 8

/** Elapsed ms on a clock that never moves back, so setting the system clock can't revive or hide one. */
export function monotonicNow(): number {
  return performance.now()
}

// performance.now() stops while the system sleeps on Linux, so an idle listener last seen before
// a suspend or resume counts as live only once it pulls again; a pull still held open stays live
// until the server ends it (bounded by MAX_PULL_WAIT_MS) or its caller aborts.
const isLive = (listener: ClientAskListener, now: number, generation: number): boolean =>
  listener.inFlight ||
  (listener.powerGeneration === generation &&
    now - listener.seenAt >= 0 &&
    now - listener.seenAt <= CLIENT_ROSTER_LIVE_MS)

/** The runtime whose server the computers listen on; a test's runtimes keep separate listeners. */
export type ClientAskListenerOwner = Pick<OrcaRuntimeService, 'getOrchestrationDb'>

const listenersByOwner = new WeakMap<ClientAskListenerOwner, Map<string, ClientAskListener>>()
// The name each computer last pulled with, so a send while it's away can still name it.
const namesByOwner = new WeakMap<ClientAskListenerOwner, Map<string, string>>()
// Each pairing a re-pair replaced, by installation, to the pairing that replaced it; kept past the
// pull that announced it, so a reply on the older conversation follows the computer.
const replacementsByOwner = new WeakMap<ClientAskListenerOwner, Map<string, string>>()

function listenersOf(owner: ClientAskListenerOwner): Map<string, ClientAskListener> {
  let listeners = listenersByOwner.get(owner)
  if (!listeners) {
    listeners = new Map()
    listenersByOwner.set(owner, listeners)
  }
  return listeners
}

const keyOf = (deviceId: string, installationId: string): string => `${deviceId}\0${installationId}`

/** A pull naming a session begins; a leave ends the session and returns null. */
export function clientAskPullStarted(
  owner: ClientAskListenerOwner,
  caller: { deviceId: string; fingerprint: string; sharedBotId?: string },
  pull: z.infer<typeof PeerMailClientAsksPull>,
  now: number = monotonicNow(),
  generation: number = systemPowerGeneration()
): ClientAskPull | null {
  const listeners = listenersOf(owner)
  const key = keyOf(caller.deviceId, pull.installationId)
  const current = listeners.get(key)
  if (pull.leave) {
    if (current?.session === pull.session) {
      listeners.delete(key)
    }
    return null
  }
  // The pairing it replaced pulls no more, so that pairing's last session stops counting.
  for (const [other, listener] of listeners) {
    if (
      pull.previousPairing !== undefined &&
      listener.fingerprint === pull.previousPairing &&
      listener.installationId === pull.installationId
    ) {
      listeners.delete(other)
    }
  }
  let names = namesByOwner.get(owner)
  if (!names) {
    names = new Map()
    namesByOwner.set(owner, names)
  }
  names.set(pull.installationId, pull.name)
  if (pull.previousPairing !== undefined && pull.previousPairing !== caller.fingerprint) {
    let replacements = replacementsByOwner.get(owner)
    if (!replacements) {
      replacements = new Map()
      replacementsByOwner.set(owner, replacements)
    }
    replacements.set(keyOf(pull.previousPairing, pull.installationId), caller.fingerprint)
  }
  listeners.set(key, {
    deviceId: caller.deviceId,
    installationId: pull.installationId,
    name: pull.name,
    fingerprint: caller.fingerprint,
    session: pull.session,
    ...(caller.sharedBotId ? { sharedBotId: caller.sharedBotId } : {}),
    bots: pull.bots ?? [],
    ...(pull.moreBots ? { moreBots: true as const } : {}),
    seenAt: now,
    powerGeneration: generation,
    pullId: (lastPullId += 1),
    inFlight: true
  })
  const ofDevice = [...listeners].filter(
    ([other, listener]) => other !== key && listener.deviceId === caller.deviceId
  )
  if (ofDevice.length >= CLIENT_INSTALLATIONS_PER_DEVICE) {
    ofDevice.sort(([, a], [, b]) => a.seenAt - b.seenAt)
    for (const [other] of ofDevice.slice(
      0,
      ofDevice.length - CLIENT_INSTALLATIONS_PER_DEVICE + 1
    )) {
      listeners.delete(other)
    }
  }
  return { key, session: pull.session, powerGeneration: generation, pullId: lastPullId }
}

/** An answered pull keeps its session; one whose caller went away ends it. Either touches only the
 *  state its own pull installed: a newer pull of the same session (a reconnect) supersedes it. */
export function clientAskPullEnded(
  owner: ClientAskListenerOwner,
  pull: ClientAskPull,
  outcome: 'answered' | 'caller_gone',
  now: number = monotonicNow(),
  generation: number = systemPowerGeneration()
): void {
  const listeners = listenersOf(owner)
  const current = listeners.get(pull.key)
  if (current?.session !== pull.session || current.pullId !== pull.pullId) {
    return
  }
  if (outcome === 'caller_gone') {
    listeners.delete(pull.key)
  } else {
    current.inFlight = false
    if (pull.powerGeneration === generation) {
      // A pull begun before a suspend or resume proves nothing about the computer after it.
      current.seenAt = now
    }
  }
}

function matchesClientSelector(listener: ClientAskListener, selector: string): boolean {
  const trimmed = selector.trim()
  return (
    listener.installationId === trimmed ||
    listener.name.trim().toLowerCase() === trimmed.toLowerCase()
  )
}

/** The listening computers a selector names: its installation id, or its name. */
export function listeningClients(
  owner: ClientAskListenerOwner,
  selector: string
): ClientAskListener[] {
  return [...listenersOf(owner).values()].filter((listener) =>
    matchesClientSelector(listener, selector)
  )
}

function liveListenersForCaller(
  owner: ClientAskListenerOwner,
  askingBotId: string | null,
  now: number,
  generation: number
): ClientAskListener[] {
  return [...listenersOf(owner).values()].filter(
    (listener) =>
      isLive(listener, now, generation) &&
      (listener.sharedBotId === undefined || listener.sharedBotId === askingBotId)
  )
}

// Single shared resolution rule for both `connectedClientRosters` and `requireListeningClient`:
// among live listeners reachable by the caller, prefer one computer's own share over its own pairing.
function resolveLiveClients(
  live: readonly ClientAskListener[],
  selector: string
): ClientAskListener[] {
  const matched = live.filter((listener) => matchesClientSelector(listener, selector))
  const oneComputer = new Set(matched.map((listener) => listener.installationId)).size === 1
  const ownShare = matched.filter((listener) => listener.sharedBotId !== undefined)
  return oneComputer && ownShare.length === 1 ? ownShare : matched
}

// The id `--on-client` and a mention token take: a generated UUID, so anything else a computer
// claims is never printed where a server's agent reads it as text or a command.
const PLAIN_ID = /^[\w-]{1,100}$/

/** Every live computer reachable by the asking agent, as `orca bot list` names it: by its
 *  installation id (`--on-client`), with the agents there it lets this Orca ask without a card.
 *  Uses the exact same resolution rule as `requireListeningClient` so listed entries and sends agree. */
export function connectedClientRosters(
  owner: ClientAskListenerOwner,
  askingBotId: string | null = null,
  now: number = monotonicNow(),
  generation: number = systemPowerGeneration()
): BotRosterClient[] {
  const live = liveListenersForCaller(owner, askingBotId, now, generation)
  const seen = new Set<string>()
  const clients: BotRosterClient[] = []
  for (const candidate of live) {
    const id = candidate.installationId
    if (seen.has(id) || !PLAIN_ID.test(id)) {
      continue
    }
    seen.add(id)
    const resolved = resolveLiveClients(live, id)
    if (resolved.length !== 1) {
      continue
    }
    const [listener] = resolved
    clients.push({
      name: toSafeDisplayLine(listener.name) || listener.installationId,
      onClient: listener.installationId,
      bots: listener.bots
        .filter((bot) => PLAIN_ID.test(bot.id))
        .map((bot) => ({ id: bot.id, name: toSafeDisplayLine(bot.name) || bot.id })),
      ...(listener.moreBots ? { moreBots: true as const } : {})
    })
  }
  return clients
}

/** `connectedClientRosters` scoped to a caller address or Orca session ID via the shared caller rule. */
export function connectedClientRostersFor(
  runtime: Pick<
    OrcaRuntimeService,
    'bots' | 'getExistingOrchestrationDbForReceipts' | 'getOrchestrationDb'
  >,
  caller: string | null | undefined
): BotRosterClient[] {
  return connectedClientRosters(runtime, clientAskCallerBotId(runtime, caller))
}

/** The name a computer last pulled with since this Orca started; null for one it hasn't seen. */
export function lastClientAskName(owner: ClientAskListenerOwner, selector: string): string | null {
  const names = namesByOwner.get(owner)
  if (!names) {
    return null
  }
  const trimmed = selector.trim()
  const byId = names.get(trimmed)
  if (byId !== undefined) {
    return byId
  }
  const wanted = trimmed.toLowerCase()
  for (const name of names.values()) {
    if (name.trim().toLowerCase() === wanted) {
      return name
    }
  }
  return null
}

export function forgetClientAskDevice(owner: ClientAskListenerOwner, deviceId: string): void {
  const listeners = listenersOf(owner)
  for (const [key, listener] of listeners) {
    if (listener.deviceId === deviceId) {
      listeners.delete(key)
    }
  }
}

/** The one live listening computer a selector names for the asking agent; refused when none is
 *  connected within the lease or two share it. */
export function requireListeningClient(
  owner: ClientAskListenerOwner,
  selector: string,
  nothingDone: string,
  askingBotId: string | null = null,
  now: number = monotonicNow(),
  generation: number = systemPowerGeneration()
): ClientAskListener {
  const live = liveListenersForCaller(owner, askingBotId, now, generation)
  const listening = resolveLiveClients(live, selector)
  if (listening.length > 1) {
    throw new OrchestrationError(
      'invalid_argument',
      `Two paired computers answer to ${selector}. ${nothingDone}`,
      { effectsApplied: false }
    )
  }
  const [client] = listening
  if (!client) {
    const known = lastClientAskName(owner, selector)
    const name = (known ? toSafeDisplayLine(known) : '') || toSafeDisplayLine(selector) || selector
    throw new OrchestrationError(
      'remote_runtime_unavailable',
      `${name} isn't connected right now; nothing was sent. Try again when it's online.`,
      { effectsApplied: false }
    )
  }
  return client
}

/** The listening computer a conversation's environment names: the same device first, so copies
 *  sharing an installation id stay apart; else the one that re-paired from `pairing`. */
export function listenerForClientEnvironment(
  owner: ClientAskListenerOwner,
  deviceId: string,
  installationId: string,
  pairing: string
): ClientAskListener | null {
  const listeners = listenersOf(owner)
  const same = listeners.get(keyOf(deviceId, installationId))
  if (same) {
    return same
  }
  // The newest pairing that replaced this one, through every re-pair since.
  const replacements = replacementsByOwner.get(owner)
  const seen = new Set<string>()
  let current = pairing
  while (!seen.has(current) && replacements?.has(keyOf(current, installationId))) {
    seen.add(current)
    current = replacements.get(keyOf(current, installationId))!
  }
  const repaired = [...listeners.values()].filter(
    (listener) =>
      listener.installationId === installationId &&
      current !== pairing &&
      listener.fingerprint === current
  )
  return repaired.length === 1 ? repaired[0]! : null
}
