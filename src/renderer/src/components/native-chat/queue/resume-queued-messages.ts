import { toast } from 'sonner'
import type { AgentSessionQueuedMessagesResumeResult } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type {
  AdmitStructuredAgentSessionAction,
  CaptureStructuredAgentSessionPresentation,
  StructuredAgentSessionMutate
} from '../session/structured/writes/use-structured-agent-session-mutate'

const METHOD = 'agentSession.queuedMessagesResume'

/** Lifts a queue's pause. Where several bots share one Resume, `botName` heads the toast of a failure. */
export async function resumeQueuedMessages(
  session: {
    mutate: StructuredAgentSessionMutate
    admit: AdmitStructuredAgentSessionAction
    capturePresentation: CaptureStructuredAgentSessionPresentation
  },
  botName?: string
): Promise<boolean> {
  if (!botName) {
    const result = await session.mutate<AgentSessionQueuedMessagesResumeResult>(METHOD, METHOD, {})
    return result?.resumed === true
  }
  const isCurrent = session.capturePresentation()
  const outcome = await session
    .admit()
    ?.write<AgentSessionQueuedMessagesResumeResult>(METHOD, METHOD, {})
  if (outcome?.kind === 'not-done' && isCurrent()) {
    toast.error(botName, { description: outcome.notice })
  }
  return outcome?.kind === 'done' && outcome.value.resumed
}
