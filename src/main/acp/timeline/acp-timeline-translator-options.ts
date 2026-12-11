import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpTextDrop } from './acp-turn-messages'

export type AcpTimelineTranslatorOptions = {
  sessionId: string
  dialect?: AcpDialect
  /** Scopes provider message ids of a `processScopedMessageIds` agent to its current process. */
  messageIdNamespace?: string
  agentName?: string
  onTextDropped?: (drop: AcpTextDrop) => void
  /** Number every turn's messages: a relayed agent's rows outlive the acquisition, and its
   *  replay rewrites the rows it saved. */
  numbersMessages?: boolean
}
