import { toast } from 'sonner'
import { openOrchestrationDispatch } from '@/lib/agent-session/open/open-agent-message-sender'
import { showChatOpenUnavailable } from '@/lib/agent-session/open/chat-open-failure-toast'
import type { StructuredSessionOpenFeedback } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { structuredSessionOpenFeedbackText } from '@/lib/agent-session/open/structured-session-open-feedback-text'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { SentAgentMention } from '../../../../../shared/orchestration/mailbox/orchestration-agent-reference'

// A mention that is gone or cannot open here says so in a short notice, not as an error.
const notice: StructuredSessionOpenFeedback = {
  unavailable: (agent, context) => showChatOpenUnavailable(context, agent),
  gone: () => toast.info(structuredSessionOpenFeedbackText.gone()),
  hostCannotOpen: () => toast.info(structuredSessionOpenFeedbackText.hostCannotOpen()),
  notLocated: (agent) => toast.info(structuredSessionOpenFeedbackText.notLocated(agent))
}

/** Opens the chat or terminal a sent message mentions, on the host of the chat that sent it. */
export async function openSentAgentMention(
  mention: SentAgentMention,
  chatHost: RuntimeClientTarget
): Promise<void> {
  await openOrchestrationDispatch(mention.address, mention.label, chatHost, { open: notice })
}
