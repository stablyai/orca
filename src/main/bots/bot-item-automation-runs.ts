// Starts the automations a bot's item write sets off. Never fails the write: a start that throws is
// only logged, as the automation's own history would show a refusal.
import type { BotItem } from '../../shared/bots/bot-items'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botItemAutomationStarts } from './bot-item-automation-events'
import type { BotItemEventRecord } from './bot-items-schema'

export function startBotItemAutomations(
  runtime: Pick<
    OrcaRuntimeService,
    | 'bots'
    | 'botItems'
    | 'listAutomationsForScope'
    | 'listAutomationRunsByAutomation'
    | 'runAutomationForEvent'
  >,
  item: BotItem,
  write: readonly BotItemEventRecord[],
  writerChats: readonly string[]
): void {
  try {
    const automations = runtime.listAutomationsForScope().automations
    const listening = automations.filter((entry) =>
      entry.on?.some((rule) => rule.source === 'item')
    )
    if (listening.length === 0) {
      return
    }
    const runs = runtime.listAutomationRunsByAutomation(listening.map((entry) => entry.id))
    const starts = botItemAutomationStarts({
      automations: listening,
      bots: runtime.bots.list(),
      item,
      write,
      writerChats,
      runChats: (id) => (runs.get(id) ?? []).flatMap((run) => run.chatSessionId ?? []),
      chatRoot: (chatId) => runtime.botItems.chatRootOf(chatId)
    })
    for (const { automationId, event } of starts) {
      void runtime
        .runAutomationForEvent(automationId, event)
        .catch((error: unknown) =>
          console.warn('[bot-items] item automation failed to start', error)
        )
    }
  } catch (error) {
    console.warn('[bot-items] item automations not checked', error)
  }
}
