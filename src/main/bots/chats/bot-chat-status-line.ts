import {
  HOME_ROTATION_FRAME_KIND,
  type HomeRotationReceipt,
  PREVIOUS_HOME_LABEL,
  PREVIOUS_HOME_PRESENTATION,
  PREVIOUS_HOME_PREFIX
} from '#shared/agent-session/journal/previous-home-note'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
// A status line Orca writes into a bot's chat, as the journal shows it: no turn, no notification.
import { randomUUID } from 'node:crypto'
import type { AgentJournalPlainStatusItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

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

/** `writeInChat` through `host`, settled once the line is written or the failure logged. */
export async function writeInChatThrough(
  host: ChatStatusLineHost,
  sessionId: string,
  body: AgentJournalPlainStatusItem,
  messageIdPrefix: string,
  id: string = randomUUID()
): Promise<boolean> {
  try {
    const destination = await host.captureAgentStartDestination(sessionId)
    if (destination) {
      const line = { body, messageId: `${messageIdPrefix}${id}` }
      return await host.appendAgentStart(destination, line, Date.now())
    }
  } catch (error) {
    console.warn('[bots] chat status line failed', error)
  }
  return false
}

export type HomeRotation = Omit<HomeRotationReceipt, 'sequence'> & { sourceSessionId: string }

export function previousHomeNote(receipt?: HomeRotationReceipt): AgentJournalPlainStatusItem {
  return {
    kind: 'status',
    presentation: PREVIOUS_HOME_PRESENTATION,
    text: PREVIOUS_HOME_LABEL,
    providerFrame: receipt
      ? {
          provider: 'orca',
          kind: HOME_ROTATION_FRAME_KIND,
          payload: boundPayload(JSON.stringify(receipt), PROVIDER_FRAME_PAYLOAD_LIMITS)
        }
      : undefined
  }
}

export function writePreviousHomeLink(
  host: ChatStatusLineHost,
  sessionId: string,
  { sourceSessionId, ...facts }: HomeRotation,
  sequence: number | undefined
) {
  return writeInChatThrough(
    host,
    sessionId,
    previousHomeNote(sequence ? { sequence, ...facts } : undefined),
    PREVIOUS_HOME_PREFIX,
    sourceSessionId
  )
}
