import {
  type AgentStatusSubject,
  serializeAgentStatusSubject
} from '#shared/agent-status/contracts/agent-status-subject'
import type { AgentStatusStore } from '#shared/agent-status/store/agent-status-store'
import { createCanonicalAgentStatusStore } from '../../../native-chat/agent-session-wire/command-details/structured-command-detail-slots'

/** Status owned by a subject (a structured session, a tmux agent) rather than by a pane's hooks. */
export class CanonicalStatusRows {
  // Lazy initialization avoids needing live crypto when the singleton module is imported.
  private storeInstance: AgentStatusStore | null = null
  readonly listingOrder = new Map<string, number>()
  readonly subjectsByPane = new Map<string, Map<string, AgentStatusSubject>>()
  private lastListingOrder = 0

  // Its private exact-command slots live and die with this instance (`commandDetailSlotsOf`).
  get store(): AgentStatusStore {
    this.storeInstance ??= createCanonicalAgentStatusStore()
    return this.storeInstance
  }

  /** Legacy rows draw from the same sequence, so both kinds list in arrival order. */
  readonly nextListingOrder = (): number => ++this.lastListingOrder

  /** Lists `subject` under its pane; answers its key. */
  list(paneKey: string, subject: AgentStatusSubject): string {
    const key = serializeAgentStatusSubject(subject)
    const subjects = this.subjectsByPane.get(paneKey) ?? new Map<string, AgentStatusSubject>()
    subjects.set(key, subject)
    this.subjectsByPane.set(paneKey, subjects)
    if (!this.listingOrder.has(key)) {
      this.listingOrder.set(key, this.nextListingOrder())
    }
    return key
  }

  reset(): void {
    this.storeInstance = null
    this.listingOrder.clear()
    this.subjectsByPane.clear()
  }
}
