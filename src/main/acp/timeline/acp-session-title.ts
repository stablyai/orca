import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { SessionUpdate } from '../generated/acp-protocol.generated'

/** Tracks the latest normalized title from the main ACP session so turn-end resends do not
 *  overwrite an Orca rename, while genuine title changes propagate. */
export class AcpSessionTitleTracker {
  private lastObserved: string | null | undefined = undefined

  observe(update: SessionUpdate, options: { live: boolean }): string | null {
    if (update.sessionUpdate !== 'session_info_update' || !Object.hasOwn(update, 'title')) {
      return null
    }
    const normalized = normalizeAgentSessionConversationName(update.title)
    if (!options.live) {
      this.lastObserved = normalized
      return null
    }
    if (normalized === null) {
      this.lastObserved = null
      return null
    }
    if (normalized === this.lastObserved) {
      return null
    }
    this.lastObserved = normalized
    return normalized
  }

  reset(): void {
    this.lastObserved = undefined
  }
}
