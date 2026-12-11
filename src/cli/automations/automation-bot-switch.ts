import {
  THREAD_REPLIES_UNSUPPORTED,
  type AutomationEventTrigger
} from '../../shared/automation-event-triggers'
import type {
  Automation,
  AutomationBotTarget
} from '../../shared/automations/automation-definition'
import { botSwitchCarryRefusals } from '../../shared/automations/automation-bot-switch-carry'
import type { AutomationOnce } from '../../shared/automation-once'
import { botEventTriggerRefusal } from '../../shared/bot-event-sources'
import { getOptionalStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { findBot, type HostBot } from '../bots/bot'
import { editNeedsBot, type BotAgentSetupEdit } from './automation-bot-create'

type BotTargetEdits = Partial<Pick<AutomationBotTarget, 'runsIn' | 'chat' | 'resultsTo'>>

/** Refuses an edit's --bot when what the automation keeps belongs to the bot it runs as now. */
function assertBotSwitch(
  automation: Pick<Automation, 'bot' | 'on' | 'once'>,
  to: HostBot,
  edits: BotTargetEdits,
  on: readonly AutomationEventTrigger[] | undefined,
  once: AutomationOnce | undefined
): void {
  if (!automation.bot) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--bot applies only to a bot's automation; a project automation can't move to a bot."
    )
  }
  const carry = botSwitchCarryRefusals(automation, to, { on, once })
  if (carry.wait) {
    throw new RuntimeClientError('invalid_argument', carry.wait)
  }
  if (automation.bot.home) {
    throw new RuntimeClientError(
      'invalid_argument',
      `It runs for the teammate whose chat made it, on the bot it runs as now; make a new automation with --bot ${to.name}.`
    )
  }
  const rules = on ?? automation.on ?? []
  if (carry.places) {
    throw new RuntimeClientError('invalid_argument', carry.places)
  }
  if (edits.resultsTo === undefined && typeof automation.bot.resultsTo === 'object') {
    throw new RuntimeClientError(
      'invalid_argument',
      `Its results post to a place looked up for the bot it runs as now; give it again with --results-to for ${to.name}.`
    )
  }
  if (carry.webhook) {
    throw new RuntimeClientError('invalid_argument', carry.webhook)
  }
  // A saved chat:<id> is one of the old bot's chats; moving it silently would send results elsewhere.
  const saved = automation.bot.chat
  if (saved && (edits.runsIn === undefined || edits.chat?.sessionId === saved.sessionId)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `It continues a chat of the bot it runs as now; add --runs-in new, chat or chat:<id> (one of ${to.name}'s chats).`
    )
  }
  if ((edits.resultsTo ?? automation.bot.resultsTo) === 'thread' && !to.threadReplies) {
    throw new RuntimeClientError('invalid_argument', THREAD_REPLIES_UNSUPPORTED)
  }
  if (carry.google) {
    throw new RuntimeClientError('invalid_argument', carry.google)
  }
  const refusal = botEventTriggerRefusal(to, rules)
  if (refusal) {
    throw new RuntimeClientError('invalid_argument', refusal)
  }
}

/** The bot an edit starts from, with its bot fields: the one --bot names when it is another bot, else
 *  the saved bot when a new agent setup starts from what that bot runs. */
export async function getBotEdit(
  client: HandlerContext['client'],
  flags: Map<string, string | boolean>,
  automation: Pick<Automation, 'bot' | 'on' | 'once'>,
  edits: BotTargetEdits,
  agentEdit: BotAgentSetupEdit | undefined,
  on: readonly AutomationEventTrigger[] | undefined,
  once: AutomationOnce | undefined
): Promise<{
  liveBot?: HostBot
  edits: BotTargetEdits & Pick<Partial<AutomationBotTarget>, 'botId'>
}> {
  const selector = getOptionalStringFlag(flags, 'bot')
  const asked = selector ? await findBot(client, selector) : undefined
  if (asked && asked.id !== automation.bot?.botId) {
    assertBotSwitch(automation, asked, edits, on, once)
    return { liveBot: asked, edits: { ...edits, botId: asked.id } }
  }
  const liveBot =
    automation.bot && editNeedsBot(automation, agentEdit)
      ? await findBot(client, automation.bot.botId)
      : undefined
  return { liveBot, edits }
}
