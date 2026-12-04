import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { SessionUpdate } from '../generated/acp-protocol.generated'

export type AcpSessionTitleStore = {
  get: (key: string) => string | undefined
  set: (key: string, title: string) => void
}

/** Tracks the latest normalized title per main ACP provider session so turn-end resends and
 *  title-less in-process reattaches do not overwrite an Orca rename, while genuine title changes
 *  propagate. */
export class AcpSessionTitleTracker {
  private readonly lastObserved: AcpSessionTitleStore

  constructor(store: AcpSessionTitleStore = new Map<string, string>()) {
    this.lastObserved = store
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
    if (!options.live || normalized === this.lastObserved.get(providerSessionId)) {
      this.lastObserved.set(providerSessionId, normalized)
      return null
    }
    this.lastObserved.set(providerSessionId, normalized)
    return normalized
  }
}
