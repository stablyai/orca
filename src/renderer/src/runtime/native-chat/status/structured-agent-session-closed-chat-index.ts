// The closed and Done chats one host lists. A workspace's array changes only when its list does.

import type {
  AgentSessionClosedChat,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'
import { isRecord } from '#shared/validation/record'
import { createStructuredAgentSessionStatusDispatch } from './structured-agent-session-status-dispatch'

export const NO_CLOSED_CHATS: readonly AgentSessionClosedChat[] = []

export type StructuredAgentSessionListedChats = ReadonlyMap<string, AgentSessionClosedChat>

/** Paired-host frames are unchecked, so an entry missing a fact is ignored. */
function isClosedChat(value: unknown): value is AgentSessionClosedChat {
  return (
    isRecord(value) &&
    typeof value.sessionId === 'string' &&
    typeof value.workspaceId === 'string' &&
    typeof value.agent === 'string' &&
    typeof value.prompt === 'string' &&
    typeof value.createdAt === 'number' &&
    Number.isFinite(value.createdAt) &&
    typeof value.closedAt === 'number' &&
    Number.isFinite(value.closedAt) &&
    (value.doneAt === undefined ||
      (typeof value.doneAt === 'number' && Number.isFinite(value.doneAt)))
  )
}

/** The naming-only snapshot says nothing about which chats are listed. */
const isWholeList = (
  event: AgentSessionStatusEvent
): event is Extract<AgentSessionStatusEvent, { type: 'snapshot' }> =>
  event.type === 'snapshot' && event.namingActiveSessionIds === undefined

const listedChats = (value: unknown): AgentSessionClosedChat[] =>
  Array.isArray(value) ? value.filter(isClosedChat) : []

const sameChat = (a: AgentSessionClosedChat, b: AgentSessionClosedChat | undefined): boolean =>
  a.sessionId === b?.sessionId &&
  a.agent === b.agent &&
  a.createdAt === b.createdAt &&
  a.closedAt === b.closedAt &&
  a.doneAt === b.doneAt &&
  a.prompt === b.prompt

export function createStructuredAgentSessionClosedChatIndex(): {
  apply: (event: AgentSessionStatusEvent) => void
  read: (workspaceId: string) => readonly AgentSessionClosedChat[]
  subscribe: (workspaceId: string, listener: () => void) => () => void
  /** Every listed chat by session, a new map per change; null until the host's first list. */
  readAll: () => StructuredAgentSessionListedChats | null
  subscribeAll: (listener: () => void) => () => void
} {
  const bySession = new Map<string, AgentSessionClosedChat>()
  let all: StructuredAgentSessionListedChats | null = null
  const byWorkspace = new Map<string, readonly AgentSessionClosedChat[]>()
  // Keyed by workspace id here, so one workspace's change wakes only its own card.
  const dispatch = createStructuredAgentSessionStatusDispatch()

  const put = (chat: AgentSessionClosedChat, touched: Set<string>): void => {
    const previous = bySession.get(chat.sessionId)
    if (previous) {
      touched.add(previous.workspaceId)
    }
    touched.add(chat.workspaceId)
    bySession.set(chat.sessionId, chat)
  }
  const relist = (touched: ReadonlySet<string>): void => {
    const lists = new Map<string, AgentSessionClosedChat[]>()
    for (const chat of bySession.values()) {
      if (touched.has(chat.workspaceId)) {
        const list = lists.get(chat.workspaceId)
        if (list) {
          list.push(chat)
        } else {
          lists.set(chat.workspaceId, [chat])
        }
      }
    }
    const changed: string[] = []
    for (const workspaceId of touched) {
      const list = lists
        .get(workspaceId)
        ?.sort((a, b) => a.createdAt - b.createdAt || a.sessionId.localeCompare(b.sessionId))
      const held = byWorkspace.get(workspaceId) ?? NO_CLOSED_CHATS
      const next = list ?? NO_CLOSED_CHATS
      if (next.length === held.length && next.every((chat, index) => sameChat(chat, held[index]))) {
        continue
      }
      if (list) {
        byWorkspace.set(workspaceId, list)
      } else {
        byWorkspace.delete(workspaceId)
      }
      changed.push(workspaceId)
    }
    if (changed.length > 0 || all === null) {
      all = new Map(bySession)
      dispatch.emit(changed)
    }
  }

  return {
    apply: (event) => {
      const touched = new Set<string>()
      if (isWholeList(event)) {
        for (const workspaceId of byWorkspace.keys()) {
          touched.add(workspaceId)
        }
        bySession.clear()
        for (const chat of listedChats(event.closedChats)) {
          put(chat, touched)
        }
      } else if (event.type === 'closed-chats') {
        for (const chat of listedChats(event.upsert)) {
          put(chat, touched)
        }
        for (const sessionId of Array.isArray(event.gone) ? event.gone : []) {
          const previous = bySession.get(sessionId)
          if (previous) {
            touched.add(previous.workspaceId)
            bySession.delete(sessionId)
          }
        }
      }
      if (touched.size > 0 || isWholeList(event)) {
        relist(touched)
      }
    },
    read: (workspaceId) => byWorkspace.get(workspaceId) ?? NO_CLOSED_CHATS,
    subscribe: dispatch.subscribeSession,
    readAll: () => all,
    subscribeAll: dispatch.subscribe
  }
}
