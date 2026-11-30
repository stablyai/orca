// A bot run Orca reattached after a restart lost the launch that would put its chat on the close
// list, so its observation does it once the run ends.
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botConversationCleanupRun } from '../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import { botOfSession } from '../bots/bot-session-tabs'
import { observeAutomationChatRun } from './observation/runtime-chat-run-observer'
import type { AutomationRunCompletionObservation } from './observation/run-completion-watcher'

/** A chat run's result; a bot run's own new conversation then goes on the close list. */
export async function observeAutomationRunChat(
  runtime: OrcaRuntimeService,
  automation: Automation | undefined,
  run: AutomationRun,
  signal: AbortSignal
): Promise<AutomationRunCompletionObservation> {
  const chat = run.chatSessionId
  const bot = chat && botOfSession(runtime.bots, chat)
  const founded = bot && botConversationCleanupRun(runtime.getOrchestrationDb(), chat) === run.id
  const observed = await observeAutomationChatRun(
    runtime,
    run,
    signal,
    Boolean(automation?.bot || founded)
  )
  if (bot && founded) {
    runtime.botRunChatCloser?.arm(bot, chat)
  }
  return observed
}
