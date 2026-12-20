import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { A2aContext } from './bot-a2a-state'

type Authority = {
  botId: string
  context: A2aContext
  wanted: () => boolean
}

const active = new WeakMap<object, Map<string, Authority>>()

export function bindBotA2aSession(runtime: object, authority: Authority): () => void {
  let sessions = active.get(runtime)
  if (!sessions) {
    sessions = new Map()
    active.set(runtime, sessions)
  }
  const { sessionId } = authority.context
  if (sessions.has(sessionId)) {
    throw new Error('External A2A session is already in use')
  }
  sessions.set(sessionId, authority)
  return () => sessions.delete(sessionId)
}

export function activeBotA2aSession(runtime: object, sessionId: string): Authority | undefined {
  return active.get(runtime)?.get(sessionId)
}

export function matchesBotA2aAudience(
  record: BotConversationActsFor | null | undefined,
  clientId: string
): boolean {
  const asker = record?.actsFor[0]
  return (
    record?.actsFor.length === 1 &&
    !record.listHolder &&
    !record.triggeredBy &&
    asker?.kind === 'external' &&
    asker.source === 'a2a' &&
    asker.clientId === clientId
  )
}
