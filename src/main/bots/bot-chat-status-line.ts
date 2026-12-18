// A status line Orca writes into a bot's chat, as the journal shows it: no turn, no notification.
import { randomUUID } from 'node:crypto'
import type { AgentJournalPlainStatusItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type ChatStatusLineHost = Pick<
  StructuredAgentSessionHost,
  'captureAgentStartDestination' | 'appendAgentStart'
>

/** An Orca status line in a chat; a failed write is logged, never thrown. */
export function noteInChat(sessionId: string | undefined, text: string): void {
  writeInChat(sessionId, { kind: 'status', text }, 'look-around')
}

/** A status line or card in a chat; a failed write is logged, never thrown. */
export function writeInChat(
  sessionId: string | undefined,
  body: AgentJournalPlainStatusItem,
  idPrefix: string
): void {
  const host = getStructuredAgentSessionHost()
  if (sessionId && host) {
    void writeInChatThrough(host, sessionId, body, `${idPrefix}:`)
  }
}

/** `writeInChat` that says whether the line landed, for a caller that must try again if it didn't. */
export async function writeInChatLanded(
  sessionId: string,
  body: AgentJournalPlainStatusItem,
  idPrefix: string
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  return host ? writeInChatThrough(host, sessionId, body, `${idPrefix}:`) : false
}

/** `writeInChat` through `host`, settled once the line is written or the failure logged. */
export async function writeInChatThrough(
  host: ChatStatusLineHost,
  sessionId: string,
  body: AgentJournalPlainStatusItem,
  messageIdPrefix: string
): Promise<boolean> {
  try {
    const destination = await host.captureAgentStartDestination(sessionId)
    if (destination) {
      const line = { body, messageId: `${messageIdPrefix}${randomUUID()}` }
      // The journal answers false when the chat's context moved on: the line is not in the chat.
      return await host.appendAgentStart(destination, line, Date.now())
    }
  } catch (error) {
    console.warn('[bots] chat status line failed', error)
  }
  return false
}
