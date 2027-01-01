import { registerProviderRelayQuitHooks } from '../shutdown-hooks/core-shutdown-hooks'
import {
  policyFor,
  type ProviderRelayHandBack,
  type ProviderRelayOpenWork
} from './provider-relay-detach-policy-for'
export { policyFor, type ProviderRelayOpenWork }
import type { ProviderRelayWorkMarkers } from './provider-relay-agent-markers'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  RELAYED_CHILD_DAEMON_DETACHED,
  RELAYED_CHILD_HANDED_OFF,
  type RelayedProviderChild
} from './relayed-provider-child'
import type { ProviderRelayCarriedWork } from './provider-relay-carried-work'
import {
  invalidateProviderRelayLookup,
  rememberKeptProviderRelay,
  type KeptProviderRelay
} from './provider-relay-launch-inventory'
import {
  noteSharedProviderRelayAttached,
  providerRelayAgentShared
} from './provider-relay-shared-agents'
import {
  pooledProviderRelayChat,
  providerRelayQuitWorkSettled,
  runProviderRelayQuitListeners
} from './provider-relay-pooled-chats'

/** Quit waits at most this for detaches before disconnecting; a closing stream detaches anyway. */
const QUIT_DETACH_WAIT_MS = 5_000
/** How long one hand-back waits for its paused reader, apart from quit's shared deadline. */
export const HAND_BACK_READER_WAIT_MS = 2_000

/** Every relay this app is attached to, by chat; quit detaches these instead of closing them. */
export const attached = new Map<string, RelayedProviderChild>()
const markersFor = new WeakMap<RelayedProviderChild, ProviderRelayWorkMarkers>()
export const carriedFor = new WeakMap<RelayedProviderChild, ProviderRelayCarriedWork>()
/** The listed relay a reattached child came from, re-listed if a quit hands it back. */
export const relayOf = new WeakMap<RelayedProviderChild, KeptProviderRelay>()
/** Attached children that kept running from before this app started. */
export const reattachedChildren = new WeakSet<RelayedProviderChild>()
/** Chats whose reattached agent went back to the daemon unopened: its end here (the next one,
 *  once) ends nothing. Any later launch for the chat retires it, so a new agent's end settles. */
export const handedBack = new Set<string>()
let quitting = false

export function track(
  chatKey: string,
  child: RelayedProviderChild,
  markers: ProviderRelayWorkMarkers,
  daemonInstance?: string
) {
  markersFor.set(child, markers)
  attached.set(chatKey, child)
  const instance = daemonInstance ?? relayOf.get(child)?.daemonInstance
  const invalidate = (): void => invalidateProviderRelayLookup(instance, child.relayId)
  child.once('exit', () => {
    if (attached.get(chatKey) === child) {
      attached.delete(chatKey)
    }
    invalidate()
  })
  // A daemon stream drop after quit began hands the agent off before eviction runs.
  child.once(RELAYED_CHILD_HANDED_OFF, () => {
    if (quitting) {
      handedOffAtQuit.add(chatKey)
    }
  })
  if (providerRelayAgentShared(markers.agent)) {
    const owner = Symbol('shared-relay-attachment')
    noteSharedProviderRelayAttached(child.relayId, true, owner)
    const letGo = (): void => {
      noteSharedProviderRelayAttached(child.relayId, false, owner)
      invalidate()
    }
    child.once('exit', letGo)
    child.once(RELAYED_CHILD_DAEMON_DETACHED, letGo)
  } else {
    child.once(RELAYED_CHILD_DAEMON_DETACHED, invalidate)
  }
}

/** From here a dropped daemon stream means quit, so relays stop trying to reattach. */
export function beginProviderRelayQuit(): void {
  quitting = true
  runProviderRelayQuitListeners()
}

export function providerRelayQuitting(): boolean {
  return quitting
}

/**
 * At quit, a relayed run (its connection rides a relay) goes on under its daemon, so the app writes
 * no turn end for it; only a run that started in this app ends with the quit. Every provider reads
 * this with where its run started, not a flag of its own.
 */
export function providerRelayRunOutlivesQuit(placement: 'direct' | 'relayed'): boolean {
  return quitting && placement === 'relayed'
}

/** Resolves when chat shutdown finished its detaches; a chat still starting may attach after quit begins. */
export function providerRelayDetachesSettled(shutdown: Promise<unknown>): Promise<void> {
  return withTimeout(
    shutdown.then(providerRelayQuitWorkSettled, providerRelayQuitWorkSettled),
    QUIT_DETACH_WAIT_MS,
    undefined
  )
}

/** True once, for the local end of the agent just handed back to the daemon still running. */
export function takeProviderRelayHandedBack(chatKey: string): boolean {
  return handedBack.delete(chatKey)
}

/** The chat's attached agent kept running from before this app started (same writer, same turn). */
export function providerRelayReattached(chatKey: string): boolean {
  const child = attached.get(chatKey)
  if (child === undefined) {
    return pooledProviderRelayChat(chatKey)?.reattached() === true
  }
  return reattachedChildren.has(child) && child.exited === null
}

/** True when quit should hand this chat's agent to the daemon rather than stop it. */
export function hasAttachedProviderRelay(chatKey: string): boolean {
  const child = attached.get(chatKey)
  if (child === undefined) {
    return pooledProviderRelayChat(chatKey)?.keepable() === true
  }
  return child.exited === null && !child.handedOff
}

/** True when this app currently holds a live local dedicated attachment for `relayId`. */
export function hasAttachedProviderRelayId(chatKey: string, relayId: string): boolean {
  const child = attached.get(chatKey)
  return (
    child !== undefined && child.relayId === relayId && child.exited === null && !child.handedOff
  )
}

/**
 * Hands the chat's agent to the daemon; it keeps working and the next launch reattaches it. Without
 * `open` (a provider that can't say what work is open) the daemon never idle-stops it.
 */
export async function detachProviderRelayForQuit(
  chatKey: string,
  open: ProviderRelayOpenWork | null
): Promise<boolean> {
  const child = attached.get(chatKey)
  const pooled = child ? undefined : pooledProviderRelayChat(chatKey)
  if (pooled) {
    if (!pooled.keepable()) {
      return false
    }
    handedOffAtQuit.add(chatKey)
    return pooled.detachForQuit(open)
  }
  const handed = detachAttached(chatKey, open)
  if (handed) {
    handedOffAtQuit.add(chatKey)
  }
  return (await handed) ?? false
}

/** A shared agent no chat here uses goes back to its daemon while the app runs: the daemon
 *  idle-stops it by `open` (null: never) after `idleStopMs` quiet, and a later open reattaches it. */
export async function detachProviderRelayToDaemon(
  chatKey: string,
  open: () => ProviderRelayOpenWork | null,
  handBack: ProviderRelayHandBack
): Promise<boolean> {
  const waitMs = providerRelayQuitting() ? undefined : HAND_BACK_READER_WAIT_MS
  return (await detachAttached(chatKey, open, handBack, waitMs)) ?? false
}

/** Null when nothing live is attached under this key. */
function detachAttached(
  chatKey: string,
  open: ProviderRelayOpenWork | null | (() => ProviderRelayOpenWork | null),
  handBack?: ProviderRelayHandBack,
  waitMs?: number
) {
  const child = attached.get(chatKey)
  const markers = child ? markersFor.get(child) : undefined
  if (!child || !markers || child.exited !== null) {
    return null
  }
  attached.delete(chatKey)
  // Listed again, as a hand-back is: a reattach this quit abandons still finds its relay.
  // Shared relays are keyed under `codex-pool:...` and looked up per chat, never by pool key.
  const relay = relayOf.get(child)
  if (relay && !providerRelayAgentShared(markers.agent)) {
    rememberKeptProviderRelay(chatKey, relay)
  }
  // A failed detach request still hands the agent off: the closing stream detaches it daemon-side,
  // and live shared hand-backs rely on daemon-verified `attachedByCaller` on the next listing.
  // Read once the child reads no more lines, so the work covers all it handled.
  const work = () => (typeof open === 'function' ? open() : open)
  return child
    .detach(
      () => policyFor(markers, carriedFor.get(child)?.merge(work()) ?? work(), handBack),
      waitMs
    )
    .catch(() => {})
    .then(() => true)
}

/** Chats whose agent this quit handed to its daemon; the process ends with the quit. */
const handedOffAtQuit = new Set<string>()

/** Handed to its daemon during this quit: its session ends without writing a turn end. */
export function providerRelayHandedOffAtQuit(chatKey: string): boolean {
  return handedOffAtQuit.has(chatKey)
}

registerProviderRelayQuitHooks({
  beginQuit: beginProviderRelayQuit,
  detachesSettled: providerRelayDetachesSettled
})
