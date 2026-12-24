import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpLocalPidProbe } from './acp-background-task-timeline'
import type { AcpTextDrop } from './acp-turn-messages'

export type AcpTimelineTranslatorOptions = {
  sessionId: string
  dialect?: AcpDialect
  agentName?: string
  onTextDropped?: (drop: AcpTextDrop) => void
  /** Number every turn's messages: a relayed agent's rows outlive the acquisition, and its
   *  replay rewrites the rows it saved. */
  numbersMessages?: boolean
  /** Present only when the provider child shares this OS PID namespace. */
  probeLocalPid?: AcpLocalPidProbe
  /** Assistant chunks held for the prefilled-think split emit no lane event; keep unprompted turns alive. */
  onBufferedAssistantText?: () => void
}
