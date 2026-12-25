// Which chats the user closed stay listed: the close-time exclusions, the listing rule, and the list
// the status feed's readers follow.
import type {
  AgentSessionClosedChat,
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import { clearSuccessor } from '../../../runtime/agent-session/records/agent-session-sender-identity-revision'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

/** Decided as the tab is closed, so the list never needs the orchestration database. */
export function retainsClosedChat(
  deps: Pick<StructuredAgentSessionHostDeps, 'isBotHome' | 'isWorkerChat'>,
  record: AgentSessionConversationView,
  status: AgentSessionStatusSummary['status'] | undefined
): boolean {
  return (
    // A chat with no message has nothing to come back to.
    (record.lastTurn !== undefined || (status ?? null) !== null) &&
    clearSuccessor(record) === null &&
    !isBotGroupMemberSession(record.sessionId) &&
    !deps.isBotHome?.(record.location.workspaceId) &&
    !deps.isWorkerChat?.(record)
  )
}

type ClosedChatTabs = Pick<AgentSessionRecordStore, 'isSessionTabVisible' | 'isSessionInBackground'>

/** Listed iff the user's last close of it is not behind a reopen and nothing holds it open. Not
 *  `isSessionExplicitlyClosed`: that waits for a backfill a new profile only runs at its next start,
 *  and the mark already proves a close. */
export function isListedClosedChat(
  record: AgentSessionConversationView,
  tabs: ClosedChatTabs
): record is AgentSessionConversationView & { userClosedAt: number } {
  return (
    record.userClosedAt !== undefined &&
    record.userClosedAt >= (record.reopenedAt ?? 0) &&
    !tabs.isSessionTabVisible(record.sessionId) &&
    !tabs.isSessionInBackground(record.sessionId)
  )
}

export type StructuredClosedChatStore = ClosedChatTabs &
  Pick<AgentSessionRecordStore, 'getConversation' | 'listConversations' | 'onRecordsChanged'>

export class StructuredAgentSessionClosedChats {
  /** The list as readers were last told it. */
  private listed = new Map<string, AgentSessionClosedChat>()
  private stopRecordWakes: (() => void) | null = null

  constructor(
    private readonly store: () => StructuredClosedChatStore | undefined,
    private readonly broadcast: (event: AgentSessionStatusEvent) => void,
    private readonly hasReaders: () => boolean
  ) {}

  /** The whole list for a new reader; changes are followed from here on. */
  read(): AgentSessionClosedChat[] {
    const store = this.store()
    if (!store) {
      return []
    }
    this.stopRecordWakes ??= store.onRecordsChanged?.(this.recordsChanged) ?? null
    this.listed = new Map(
      store
        .listConversations()
        .flatMap((record) =>
          isListedClosedChat(record, store) ? [[record.sessionId, closedChat(record)]] : []
        )
    )
    return [...this.listed.values()]
  }

  /** Stops following once nobody reads. */
  release(): void {
    if (this.hasReaders()) {
      return
    }
    this.stopRecordWakes?.()
    this.stopRecordWakes = null
    this.listed.clear()
  }

  private readonly recordsChanged = (sessionIds: readonly string[], tabsChanged: boolean): void => {
    const store = this.store()
    if (!store || !this.hasReaders()) {
      this.release()
      return
    }
    const upsert: AgentSessionClosedChat[] = []
    const gone: string[] = []
    // A tab-table change writes no record, so every listed chat is asked again.
    for (const id of new Set(tabsChanged ? [...sessionIds, ...this.listed.keys()] : sessionIds)) {
      const record = store.getConversation(id)
      const previous = this.listed.get(id)
      if (!record || !isListedClosedChat(record, store)) {
        if (this.listed.delete(id)) {
          gone.push(id)
        }
        continue
      }
      const next = closedChat(record)
      if (!previous || !sameClosedChat(previous, next)) {
        this.listed.set(id, next)
        upsert.push(next)
      }
    }
    if (upsert.length > 0 || gone.length > 0) {
      this.broadcast({ type: 'closed-chats', upsert, gone })
    }
  }
}

function closedChat(
  record: AgentSessionConversationView & { userClosedAt: number }
): AgentSessionClosedChat {
  return {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    agent: record.provider,
    createdAt: record.createdAt,
    closedAt: record.userClosedAt,
    prompt: record.lastTurn?.prompt ?? ''
  }
}

function sameClosedChat(a: AgentSessionClosedChat, b: AgentSessionClosedChat): boolean {
  return (
    a.workspaceId === b.workspaceId &&
    a.agent === b.agent &&
    a.createdAt === b.createdAt &&
    a.closedAt === b.closedAt &&
    a.prompt === b.prompt
  )
}
