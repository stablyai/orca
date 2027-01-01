// The run Orca records on a bot automation run's message, from the same inputs its text is composed from.
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { BotAgent } from '#shared/bots/core/bot-agents'
import {
  MAX_AUTOMATION_EVENT_TEXT_LENGTH,
  type AutomationRunEvent
} from '#shared/automation-event-triggers'
import { onceRunEnding } from '#shared/automation-once'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  botAutomationFacts,
  type BotAutomationFactsSource
} from '#shared/bots/automations/bot-automation-rows'
import type {
  AutomationRunMessage,
  AutomationRunMessageEvent
} from '#shared/automations/automation-run-message'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { AutomationEventAsker } from './automation-event-prompt'

function runEvent(
  event: AutomationRunEvent,
  run: Pick<AutomationRun, 'trigger'>,
  asker: AutomationEventAsker | null
): AutomationRunMessageEvent {
  const { source, occurredAt, place, url, actor, text, webhook } = event
  return {
    source,
    event: event.event,
    occurredAt,
    ...(place ? { place } : {}),
    ...(url ? { url } : {}),
    ...(actor ? { actor } : {}),
    // Run now replays the latest event; it never comes by itself.
    ...(run.trigger === 'manual' ? { replayed: true as const } : {}),
    // As automationRunPrompt quotes it.
    ...(text ? { text: sliceAtCodeUnitLimit(text, MAX_AUTOMATION_EVENT_TEXT_LENGTH) } : {}),
    ...(text && text.length > MAX_AUTOMATION_EVENT_TEXT_LENGTH
      ? { textShortened: true as const }
      : {}),
    ...(asker ? { asker } : {}),
    ...(webhook
      ? {
          webhook: {
            hookId: webhook.hookId,
            callId: webhook.callId,
            ...(webhook.sample ? { sample: true as const } : {}),
            ...(webhook.firstCall ? { firstCall: true as const } : {})
          }
        }
      : {})
  }
}

/** A result posted anywhere else (a group room's reply included) is read from the run's own turn. */
function answersOnlyInItsChat(bot: Automation['bot']): boolean {
  return (
    bot?.runsIn === 'chat' &&
    (bot.resultsTo === 'chat' || bot.resultsTo === 'none') &&
    !bot.chat?.toConversation &&
    !isBotGroupMemberSession(bot.chat?.sessionId)
  )
}

/** Undefined when the sent text doesn't start with the saved prompt, so the chat can't show the
 *  instructions apart from the event; it then draws the message as it always has. */
export function captureAutomationRunMessage(
  automation: BotAutomationFactsSource & Pick<Automation, 'prompt'>,
  run: Pick<AutomationRun, 'id' | 'trigger' | 'scheduledFor' | 'event' | 'rerun'>,
  text: string,
  asker: AutomationEventAsker | null,
  permission?: {
    botId?: string
    explicitPermissionMode?: AgentChatPermissionChoice
    ceilingAgent?: BotAgent
  }
): AutomationRunMessage | undefined {
  if (!text.startsWith(automation.prompt)) {
    return undefined
  }
  const wait = onceRunEnding(automation, run)
  const botId = permission?.botId ?? automation.bot?.botId
  return {
    runId: run.id,
    automation: botAutomationFacts(automation),
    trigger: run.trigger,
    ...(automation.bot?.home ? { home: automation.bot.home } : {}),
    ...(automation.bot?.isFor ? { isFor: automation.bot.isFor } : {}),
    ...(botId ? { botId } : {}),
    ...(permission?.explicitPermissionMode !== undefined
      ? { explicitPermissionMode: permission.explicitPermissionMode }
      : {}),
    ...(permission?.ceilingAgent ? { ceilingAgent: permission.ceilingAgent } : {}),
    ...(run.trigger === 'scheduled' || run.rerun ? { scheduledFor: run.scheduledFor } : {}),
    ...(wait ? { wait } : {}),
    ...(automation.bot?.chat?.toConversation ? { toConversation: true as const } : {}),
    // One for someone else never joins a turn that isn't theirs.
    ...(answersOnlyInItsChat(automation.bot) && !automation.bot?.isFor
      ? { sharesTurn: true as const }
      : {}),
    ...(run.event ? { event: runEvent(run.event, run, asker) } : {}),
    instructionsLength: automation.prompt.length
  }
}
