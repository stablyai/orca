import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { KeptProviderRelay } from './provider-relay-launch-inventory'

/** `relay` null: the chat wasn't listed here, so every shared integration is told. */
type Dropped = (chatKey: string, relay: KeptProviderRelay | null) => void

/** A shared integration's side of a chat: `dropped` hears one that no longer wants its part. */
export type SharedProviderRelayAgent = {
  dropped: Dropped
  /** Whether the chat still has a part (a lease, held threads, a stop under way) on this relay,
   *  which this app holds attached; false once its part ended though others keep the agent. */
  holds?: (chatKey: string, relayId: string) => boolean
}

/** Integrations whose one agent serves many chats: a chat's drop never closes it, its owner does. */
const sharedAgents = new Map<string, SharedProviderRelayAgent>()

/** Shared relays this app is attached to, keyed to a lightweight per-attachment token. */
const sharedAttachedHere = new Map<string, symbol>()
const DEFAULT_SHARED_OWNER = Symbol('default-shared-owner')

export function registerSharedProviderRelayAgent(
  agent: string,
  shared: SharedProviderRelayAgent
): void {
  sharedAgents.set(agent, shared)
}

export function providerRelayAgentShared(agent: string | null): boolean {
  return agent !== null && sharedAgents.has(agent)
}

/** Who hears a chat that no longer wants its part of a shared agent; undefined for any other. */
export function sharedProviderRelayDropped(agent: string | null): Dropped | undefined {
  return agent === null ? undefined : sharedAgents.get(agent)?.dropped
}

/** This app attached (or let go of) a shared relay; an owner token prevents stale teardowns from clearing a newer attach. */
export function noteSharedProviderRelayAttached(
  relayId: string,
  attachedHere: boolean,
  owner: symbol = DEFAULT_SHARED_OWNER
): void {
  if (attachedHere) {
    sharedAttachedHere.set(relayId, owner)
  } else if (owner === DEFAULT_SHARED_OWNER || sharedAttachedHere.get(relayId) === owner) {
    sharedAttachedHere.delete(relayId)
  }
}

/** A chat whose part of a shared agent this app holds attached has ended, though the agent runs on
 *  for other chats: its run is over. */
export function sharedProviderRelayPartEnded(chatKey: string, info: ProviderRelayInfo): boolean {
  const agent = info.agent === null ? undefined : sharedAgents.get(info.agent)
  return sharedAttachedHere.has(info.relayId) && agent?.holds?.(chatKey, info.relayId) === false
}

/** Attached by another client (not this app's own shared agent, and not this client's own daemon-verified shared attachment). */
export function providerRelayAttachedByOther(info: ProviderRelayInfo): boolean {
  return (
    info.attached &&
    !sharedAttachedHere.has(info.relayId) &&
    !(providerRelayAgentShared(info.agent) && info.attachedByCaller === true)
  )
}

/** A deleted chat no relay was listed for: every shared integration hears it. */
export function sharedProviderRelayChatDropped(chatKey: string): void {
  for (const { dropped } of sharedAgents.values()) {
    dropped(chatKey, null)
  }
}

const claims = new Set<string>()

/** This app owns a fresh shared launch through first attachment and stream recovery. */
export function claimProviderRelayLaunch(chatKey: string): () => void {
  claims.add(chatKey)
  return () => void claims.delete(chatKey)
}

export const providerRelayLaunchClaimed = (chatKey?: string): boolean =>
  chatKey !== undefined && claims.has(chatKey)
