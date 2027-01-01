import { openAgentMessageSender } from '@/lib/agent-session/open/open-agent-message-sender'
import { agentMessageSessionWorker } from '#shared/agent-session/view/messages/agent-message-dispatch'
import { useNativeChatWorkers } from '../../native-chat-workers-context'
import { useOpenChatWorker } from '../../workers/use-open-chat-worker'

type OpenSenderArgs = Parameters<typeof openAgentMessageSender>

/** Opens a message's sender: this chat's own worker beside it, anyone else where they are. */
export function useOpenMessageSender(): (...args: OpenSenderArgs) => void {
  const workers = useNativeChatWorkers()
  const openWorker = useOpenChatWorker()
  return (...args) => {
    const [from, sender, , , dispatchId] = args
    const worker = agentMessageSessionWorker(
      { agentStartDispatchId: dispatchId, from: { ...from, senders: [sender] } },
      workers
    )
    if (worker?.chatSessionId && openWorker) {
      openWorker(worker)
    } else {
      void openAgentMessageSender(...args)
    }
  }
}
