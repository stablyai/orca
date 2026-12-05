// Moving a bot's automation to another bot on edit, beside the changes the same edit makes.
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import {
  isWebhookTrigger,
  type AutomationEventTrigger
} from '../../shared/automation-event-triggers'
import type { HandlerContext } from '../dispatch/dispatch'
import { getPresentStringFlag } from '../arguments/flags'
import { findBot, type HostBot } from '../bots/bot'
import { RuntimeClientError } from '../runtime/connection/types'
import { editedBotTarget, editNeedsBot, type BotAgentSetupEdit } from './automation-bot-create'
import { getEventTriggersFlag } from './automation-event-triggers-cli'

/** What a move would keep from the old bot, which the new one can't own; null when nothing. */
function keptOwnedByOldBot(
  current: Pick<Automation, 'bot' | 'once' | 'on'>,
  next: AutomationBotTarget,
  nextOn: readonly AutomationEventTrigger[] | undefined
): string | null {
  const { bot, once, on } = current
  if (bot?.chat && next.chat?.sessionId === bot.chat.sessionId) {
    return "--bot can't move an automation that continues a chat saved for the old bot; pass --runs-in new, or --runs-in chat:<id> for one of the new bot's chats."
  }
  if ((nextOn ?? on ?? []).some(isWebhookTrigger)) {
    return "--bot can't move an automation with a webhook.call rule: the webhook belongs to its bot. Drop it with --on none, or create the automation for the other bot."
  }
  if (once) {
    return "--bot can't move a wait: it answers the chat that asked for it. Let it run first, or create the wait with the other bot."
  }
  return null
}

/** The bot target an edit saves, and the bot agent choices start from, for the pin notice. */
export async function editedAutomationBotTarget(
  client: HandlerContext['client'],
  current: Pick<Automation, 'bot' | 'once' | 'on'>,
  flags: Map<string, string | boolean>,
  edits: Partial<Pick<AutomationBotTarget, 'runsIn' | 'chat' | 'resultsTo'>>,
  agentEdit: BotAgentSetupEdit | undefined
): Promise<{ bot: AutomationBotTarget | undefined; liveBot: HostBot | undefined }> {
  const moveTo = getPresentStringFlag(flags, 'bot')
  const moved = moveTo ? await findBot(client, moveTo) : undefined
  const saved = current.bot
  if (moved && !saved) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--bot moves a bot's automation to another bot; this automation belongs to a project"
    )
  }
  const liveBot =
    moved ??
    (saved && editNeedsBot(current, agentEdit) ? await findBot(client, saved.botId) : undefined)
  const edited = editedBotTarget(current, edits, agentEdit, liveBot)
  if (!moved || !saved || moved.id === saved.botId) {
    return { bot: edited, liveBot }
  }
  const refusal = keptOwnedByOldBot(current, edited ?? saved, getEventTriggersFlag(flags))
  if (refusal) {
    throw new RuntimeClientError('invalid_argument', refusal)
  }
  return { bot: { ...(edited ?? saved), botId: moved.id }, liveBot }
}
