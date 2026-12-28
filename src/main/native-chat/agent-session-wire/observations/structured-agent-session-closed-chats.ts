// Which chats the user closed or moved to Done stay listed: the exclusions decided at that moment, the
// listing rule, and the list the status feed's readers follow.
import type {
  AgentSessionClosedChat,
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '#shared/agent-session/agent-session-wire'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import { clearSuccessor } from '../../../runtime/agent-session/records/agent-session-sender-identity-revision'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'

/** Decided as the chat is closed or moved to Done, so the list never needs the orchestration database. */
export function retainsClosedChat(
  deps: Pick<StructuredAgentSessionHostDeps, 'isBotHome' | 'isWorkerChat'>,
  record: AgentSessionConversationView,
  status: AgentSessionStatusSummary['status'] | undefined
): boolean {
  return (
    // No message, nothing to come back to; /clear drops the last turn but keeps the messages.
    (record.lastTurn !== undefined ||
      record.conversationCommand?.command === 'clear' ||
      (status ?? null) !== null) &&
    clearSuccessor(record) === null &&
    !isBotGroupMemberSession(record.sessionId) &&
    !deps.isBotHome?.(record.location.workspaceId) &&
    !deps.isWorkerChat?.(record)
  )
}

type ClosedChatTabs = Pick<AgentSessionRecordStore, 'isSessionTabVisible' | 'isSessionInBackground'>

/** Closed iff the user's last close of it is not behind a reopen and nothing holds it open. Not
 *  `isSessionExplicitlyClosed`: that waits for a backfill a new profile only runs at its next start,
 *  and the mark already proves a close. */
function isClosedByUser(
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

/** Null for a chat that is neither. A Done chat is listed even while open, so every reader sees the mark. */
function listedChat(
  record: AgentSessionConversationView,
  tabs: ClosedChatTabs
): AgentSessionClosedChat | null {
  const { userDoneAt: doneAt } = record
  const closedAt = isClosedByUser(record, tabs) ? record.userClosedAt : doneAt
  return closedAt === undefined
    ? null
    : {
        sessionId: record.sessionId,
        workspaceId: record.location.workspaceId,
        agent: record.provider,
        createdAt: record.createdAt,
        closedAt,
        ...(doneAt !== undefined ? { doneAt } : {}),
        prompt: record.lastTurn?.prompt ?? ''
      }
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
      store.listConversations().flatMap((record) => {
        const chat = listedChat(record, store)
        return chat ? [[chat.sessionId, chat]] : []
      })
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
      const next = record && listedChat(record, store)
      if (!next) {
        if (this.listed.delete(id)) {
          gone.push(id)
        }
        continue
      }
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

function sameClosedChat(a: AgentSessionClosedChat, b: AgentSessionClosedChat): boolean {
  return (
    a.workspaceId === b.workspaceId &&
    a.agent === b.agent &&
    a.createdAt === b.createdAt &&
    a.closedAt === b.closedAt &&
    a.doneAt === b.doneAt &&
    a.prompt === b.prompt
  )
}
