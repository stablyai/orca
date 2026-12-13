import { useContext } from 'react'
import type { AgentMessageSender } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import type { WorkerMailCompletion } from '../../../../../../shared/agent-session/view/messages/worker-mail-completion'
import { agentMessageSessionWorker } from '../../../../../../shared/agent-session/view/messages/agent-message-dispatch'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useNativeChatWorkers } from '../../native-chat-workers-context'
import { openNativeChatWorkerPreview } from '../../subagents/native-chat-open-subagent'
import { NativeChatSubagentSheetHost } from '../../subagents/NativeChatSubagentSheetLayer'

export function useOpenCodexWorkerSender(
  sender: AgentMessageSender,
  target: RuntimeClientTarget | undefined,
  dispatchId?: string,
  completion?: WorkerMailCompletion
): (() => void) | undefined {
  const host = useContext(NativeChatSubagentSheetHost)
  const workers = useNativeChatWorkers()
  const { address, orcaSessionId } = sender.party
  if (!host || !target || (completion && completion.from !== address)) {
    return undefined
  }
  const worker = agentMessageSessionWorker(
    {
      agentStartDispatchId: completion?.dispatchId ?? dispatchId,
      from: { kind: 'agent', senders: [sender], orchestration: null }
    },
    workers
  )
  if (
    worker?.chatSessionId &&
    (worker.agent ?? sender.agent) === 'codex' &&
    (orcaSessionId === worker.chatSessionId ||
      address === worker.address ||
      address === `dispatch:${worker.dispatchId}`) &&
    (!completion || (worker.runId === completion.runId && worker.taskId === completion.taskId))
  ) {
    return () => openNativeChatWorkerPreview(host.paneKey, { worker, target, prompt: '' })
  }
  // The roster retains only recent dispatches. A completion can still address its own chat and task.
  if (!worker && completion && sender.agent === 'codex' && orcaSessionId && !sender.host) {
    return () =>
      openNativeChatWorkerPreview(host.paneKey, {
        target,
        prompt: '',
        worker: {
          dispatchId: completion.dispatchId,
          title: sender.name ?? 'Codex',
          host: 'local',
          chatSessionId: orcaSessionId,
          state: completion.outcome === 'succeeded' ? 'completed' : 'failed',
          settledAt: null
        }
      })
  }
  return undefined
}
