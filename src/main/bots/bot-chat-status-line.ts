// A status line Orca writes into a bot's chat, as the journal shows it: no turn, no notification.
import { randomUUID } from 'node:crypto'
import type { AgentJournalPlainStatusItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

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
  if (sessionId) {
    void writeInChatNow(sessionId, body, idPrefix)
  }
}

/** `writeInChat`, settled: true once the line is in the chat's journal. */
export async function writeInChatNow(
  sessionId: string,
  body: AgentJournalPlainStatusItem,
  idPrefix: string
): Promise<boolean> {
  try {
    const host = getStructuredAgentSessionHost()
    const captured = await host?.captureAgentStartDestination(sessionId)
    if (!host || !captured) {
      return false
    }
    const line = { body, messageId: `${idPrefix}:${randomUUID()}` }
    return await host.appendAgentStart(captured, line, Date.now())
  } catch (error) {
    console.warn('[bots] chat status line failed', error)
    return false
  }
}
