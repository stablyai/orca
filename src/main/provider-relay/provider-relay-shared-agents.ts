import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type { KeptProviderRelay } from './provider-relay-launch-inventory'
import type { ProviderRelayPlacedRun } from './provider-relay-placed-records'

/** `relay` null: the chat wasn't listed here, so every shared integration is told. */
type Dropped = (chatKey: string, relay: KeptProviderRelay | null) => void

/** A shared integration's side of a chat: `dropped` hears one that no longer wants its part. */
export type SharedProviderRelayAgent = {
  dropped: Dropped
  endedWorkload?: (chatKey: string, relayId: string, daemonInstance: string) => string | undefined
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
export function sharedProviderRelayPartEnded(
  chatKey: string,
  info: ProviderRelayInfo,
  instance: string,
  run: ProviderRelayPlacedRun['placement'] | null
): boolean {
  const agent = info.agent === null ? undefined : sharedAgents.get(info.agent)
  if (!sharedAttachedHere.has(info.relayId)) {
    return false
  }
  const ended = agent?.endedWorkload?.(chatKey, info.relayId, instance)
  return (
    ended !== undefined &&
    (run === null ||
      (run.relayId === info.relayId && run.daemon.instance === instance && run.workload === ended))
  )
}

/**
 * Attached by another client (or an active local dedicated attachment). A daemon-verified
 * caller-owned attachment with no live local dedicated binding is a lingering self-attachment
 * after a failed hand-back detach and remains reclaimable on the next retry.
 */
export function providerRelayAttachedByOther(
  info: ProviderRelayInfo,
  locallyBound = false
): boolean {
  if (!info.attached || sharedAttachedHere.has(info.relayId)) {
    return false
  }
  if (info.attachedByCaller === true) {
    return !providerRelayAgentShared(info.agent) && locallyBound
  }
  return true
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
