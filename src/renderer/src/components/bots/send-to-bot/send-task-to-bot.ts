// Send to bot's one step: a new chat with the bot, the task's link and note as its first message, then
// that chat opened.
import { sendStructuredAgentSessionMessage } from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { track } from '@/diagnostics/telemetry/telemetry'
import { translate } from '@/i18n/i18n'
import { readHostBots, startBotSession } from '@/lib/bot-catalog'
import { isBotHostDown } from '@/lib/bot-host-views'
import { botTarget, isSameBot, type BotRef } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import { formatBotTaskHandoff } from '../../../../../shared/bots/bot-task-handoff'
import type { EventProps } from '../../../../../shared/telemetry/telemetry-event-classification'
import { botErrorMessage } from '../bot-presentation'
import { openReviewedBotChat } from '../bot-session-open'
import { closeSendTaskToBot, type SendTaskToBotTarget } from './send-task-to-bot-open'

/** Whether the bot can take a task now: its host answers and it isn't paused. */
export function canTakeTask(bot: Bot): boolean {
  return !bot.paused && !isBotHostDown(bot.hostId)
}

/** Why it wasn't sent, for the picker to show over the kept note; null once the chat has it. */
export async function sendTaskToBot(
  { task, surface }: SendTaskToBotTarget,
  picked: BotRef & { name: string },
  note: string
): Promise<string | null> {
  const report = (result: EventProps<'bot_task_sent'>['result']): void =>
    track('bot_task_sent', {
      provider: task.provider,
      surface,
      result,
      has_note: note.trim() !== ''
    })
  const notSent = (): string =>
    translate('bots.sendTask.notSent', "Couldn't send this to {{bot}}. Try again.", {
      bot: picked.name
    })

  const message = formatBotTaskHandoff(task, note)
  // The pick can be minutes old: the bot may be deleted, paused or out of reach since.
  const bot = readHostBots(picked.hostId).find((entry) => isSameBot(entry, picked))
  if (!bot || !canTakeTask(bot)) {
    report('bot_unavailable')
    return translate(
      'bots.sendTask.unavailable',
      "{{bot}} can't take this now. Pick another bot.",
      {
        bot: picked.name
      }
    )
  }
  if (!message) {
    report('start_failed')
    return notSent()
  }
  let sessionId: string
  try {
    sessionId = await startBotSession(bot, {})
  } catch (error) {
    report('start_failed')
    return botErrorMessage(error)
  }
  const sent = sendStructuredAgentSessionMessage({
    sessionId,
    target: botTarget(bot),
    text: message.text,
    callerKeepsText: true
  })
  const outcome = await sent?.outcome
  if (outcome !== 'recorded' && outcome !== 'unconfirmed') {
    // The empty chat stays: its host gives it back as the next new chat, so a retry adds none.
    report('send_failed')
    return notSent()
  }
  closeSendTaskToBot()
  // An unconfirmed message may have arrived, so its chat shows it instead of a retry sending it twice.
  const opened = await openReviewedBotChat(bot, sessionId).catch(() => false)
  report(outcome === 'unconfirmed' ? 'send_failed' : opened ? 'sent' : 'open_failed')
  return null
}
