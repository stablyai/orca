import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpStructuredChildren } from '../session/children/acp-structured-child-lifecycle'

export type AcpSessionTitleStore = {
  get: (key: string) => string | undefined
  set: (key: string, title: string) => void
}

const stores = new WeakMap<AcpStructuredChildren, AcpSessionTitleStore>()

/** One owner's title baselines across child restarts, keyed by `<chat>:<provider session>`; the
 *  owner is a session adapter's children, so a fresh adapter starts with none of them. */
export function acpSessionTitleStoreFor(children: AcpStructuredChildren): AcpSessionTitleStore {
  const existing = stores.get(children)
  if (existing) {
    return existing
  }
  const store = new BoundedMap<string, string>({ maxEntries: 2_048 })
  stores.set(children, store)
  return store
}

/** Tracks the latest normalized title per main ACP provider session locally, seeded from an
 *  optional bounded store across in-process reattaches so cache eviction cannot cause a live
 *  session's duplicate turn-end snapshot to overwrite an Orca rename. */
export class AcpSessionTitleTracker {
  private readonly local = new Map<string, string>()

  constructor(private readonly shared?: AcpSessionTitleStore) {}

  knows(providerSessionId: string): boolean {
    return this.local.has(providerSessionId) || this.shared?.get(providerSessionId) !== undefined
  }

  /** Adopt a baseline observed before this tracker existed, e.g. one persisted by an earlier launch. */
  seed(providerSessionId: string, title: string): void {
    this.local.set(providerSessionId, title)
    this.shared?.set(providerSessionId, title)
  }

  current(providerSessionId: string): string | undefined {
    return this.local.get(providerSessionId) ?? this.shared?.get(providerSessionId)
  }

  observe(
    providerSessionId: string,
    update: SessionUpdate,
    options: { live: boolean }
  ): string | null {
    if (update.sessionUpdate !== 'session_info_update' || !Object.hasOwn(update, 'title')) {
      return null
    }
    const normalized = normalizeAgentSessionConversationName(update.title)
    if (normalized === null) {
      return null
    }
    const previous = this.local.get(providerSessionId) ?? this.shared?.get(providerSessionId)
    this.local.set(providerSessionId, normalized)
    this.shared?.set(providerSessionId, normalized)
    if (!options.live || normalized === previous) {
      return null
    }
    return normalized
  }
}
