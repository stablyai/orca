import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { TopoRuntimeService } from '../../runtime/topo-runtime'
import { readAutomationRunReceipt } from '../launch/automation-run-receipt'
import { automationRunOperationId } from '../launch/automation-run-operation'
import type { AutomationRunCompletionObservation } from './run-completion-watcher'
import { tuiAgentDisplayName } from '../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { ChatRunInputWait } from './chat-run-watch-clock'
import { observeChatPromptReply, OBSERVE_DEADLINE_MS } from './runtime-chat-run-observer'

// Split out of runtime-chat-run-observer.ts to keep that file under the line ratchet.

export type ObserveAutomationChatRunOptions = Omit<ChatRunInputWait, 'waitingSince'> & {
  automation?: Automation
  quietMs?: number
}

/** The run's prompt message id: run-derived for self-sent runs, or from its accepted chat receipt. */
export function resolveAutomationChatRunMessageId(
  store: Parameters<typeof readAutomationRunReceipt>[0] | undefined,
  run: Pick<AutomationRun, 'id' | 'createdAt' | 'chatSessionId'>,
  sentByRun: boolean
): string | null {
  if (sentByRun) {
    return automationRunOperationId(run, 'run-message')
  }
  const receipt = store ? readAutomationRunReceipt(store, run) : null
  return receipt?.kind === 'chat' && receipt.sessionId === run.chatSessionId && receipt.accepted
    ? receipt.messageId
    : null
}

/** `sentByRun`: the run sent its prompt into an existing or new chat itself, under its run-derived
 *  message id, rather than through a launch that leaves a receipt. */
export async function observeAutomationChatRun(
  runtime: TopoRuntimeService,
  run: AutomationRun,
  signal: AbortSignal,
  sentByRun = false,
  options: ObserveAutomationChatRunOptions = {}
): Promise<AutomationRunCompletionObservation> {
  if (!run.chatSessionId) {
    throw new Error('Chat session unavailable')
  }
  const store = await runtime.openAgentSessionRecordStore()
  const agent =
    tuiAgentDisplayName(store.getConversation(run.chatSessionId)?.provider ?? 'Agent') ?? 'Agent'
  const messageId = resolveAutomationChatRunMessageId(store, run, sentByRun)
  if (!messageId) {
    return {
      status: 'dispatch_failed',
      error: `${agent} could not confirm this run's prompt. Open the chat before running again.`
    }
  }
  const automation =
    options.automation ??
    (typeof runtime.requireStore === 'function'
      ? runtime
          .requireStore()
          .listAutomations?.()
          .find((entry) => entry.id === run.automationId)
      : undefined)
  return observeChatPromptReply(
    runtime,
    {
      sessionId: run.chatSessionId,
      messageId,
      agent,
      // Time spent waiting on the user does not count against the watch.
      deadlineAt:
        (run.dispatchedAt ?? run.createdAt) + OBSERVE_DEADLINE_MS + (run.inputWaitMs ?? 0),
      ...(sentByRun ? { sentByRunId: run.id } : {})
    },
    signal,
    {
      onWaitingForInput: options.onWaitingForInput,
      inputWaitTimeoutMs: options.inputWaitTimeoutMs,
      ...(run.status === 'waiting_for_input' && run.waitingForInput
        ? { waitingSince: run.waitingForInput.since }
        : {}),
      notice: { run, automation, quietMs: options.quietMs }
    }
  )
}
