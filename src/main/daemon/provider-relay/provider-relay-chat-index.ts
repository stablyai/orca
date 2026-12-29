// The daemon's relays by chat, so a list asked for a few chats never walks every relay.
import {
  TOOL_RELAY_FRONT_REQUIREMENT,
  type ProviderRelayInfo
} from '../protocol/daemon-provider-relay-protocol'

/** At most this many chats per filtered list; an app asks for more in further lists. */
export const MAX_LISTED_CHAT_KEYS = 1_024

/** Adds caller-scoped ownership and tool-front requirements to a listed relay's info row. */
export function listedProviderRelayInfo(
  relay: {
    readonly relayId: string
    readonly attachedClientId: string | null
    info: () => ProviderRelayInfo
  },
  callerClientId: string | undefined,
  holdsToolGrants: boolean
): ProviderRelayInfo {
  const attachedByCaller = callerClientId !== undefined && relay.attachedClientId === callerClientId
  return {
    ...relay.info(),
    ...(attachedByCaller ? { attachedByCaller: true as const } : {}),
    ...(holdsToolGrants
      ? { toolGrants: true as const, requires: [TOOL_RELAY_FRONT_REQUIREMENT] }
      : {})
  }
}

export class ProviderRelayChatIndex<Relay extends { readonly chatKey: string }> {
  private readonly byChat = new Map<string, Set<Relay>>()

  add(relay: Relay): Relay {
    const relays = this.byChat.get(relay.chatKey) ?? new Set<Relay>()
    relays.add(relay)
    this.byChat.set(relay.chatKey, relays)
    return relay
  }

  /** Takes `relay` out of `all` (the daemon's relays by id) and out of this index. */
  removeFrom(all: Map<string, Relay>, relay: Relay & { readonly relayId: string }): void {
    all.delete(relay.relayId)
    const relays = this.byChat.get(relay.chatKey)
    relays?.delete(relay)
    if (relays?.size === 0) {
      this.byChat.delete(relay.chatKey)
    }
  }

  /** The relays a list answers with: those `named` by id (skipping gone ones), else those of
   *  `chatKeys`, else every relay in `all`. */
  listed(all: Map<string, Relay>, named?: readonly string[], chatKeys?: unknown): Relay[] {
    if (named) {
      return named.flatMap((relayId) => all.get(relayId) ?? [])
    }
    return this.pick(chatKeys) ?? [...all.values()]
  }

  clear(): void {
    this.byChat.clear()
  }

  /** Whether any relay of this one chat passes `test`; never walks another chat's relays. Takes wire input. */
  some(chatKey: unknown, test: (relay: Relay) => boolean): boolean {
    for (const relay of (typeof chatKey === 'string' && this.byChat.get(chatKey)) || []) {
      if (test(relay)) {
        return true
      }
    }
    return false
  }

  /** The relays of the named chats; null when the request names none it can read (list them all). */
  pick(chatKeys: unknown): Relay[] | null {
    if (!Array.isArray(chatKeys) || chatKeys.length > MAX_LISTED_CHAT_KEYS) {
      return null
    }
    const keys = new Set(chatKeys.filter((key): key is string => typeof key === 'string'))
    return [...keys].flatMap((key) => [...(this.byChat.get(key) ?? [])])
  }
}
