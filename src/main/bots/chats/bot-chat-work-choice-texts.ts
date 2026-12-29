import {
  type BotWorkChoiceTexts,
  botWorkChoiceTexts
} from '#shared/bots/settings/bot-work-choice-texts'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import type { SessionPartyReader } from '../../runtime/orchestration/addressing/session-party-reader'
import type { BotController } from '../core/bot-controller'
import { isWorkerSession } from './bot-session-instructions'
import { botOfSession } from './bot-session-tabs'

/** The texts of the bot whose chat `sessionId` is; a worker in its home and any other chat get the
 *  ones nobody changed, whatever the host's default for bots. */
export function botChatWorkChoiceTexts(
  bots: Pick<BotController, 'list' | 'workChoices'>,
  sessionId: string,
  orchestrationDb?: () => SessionPartyReader | null
): BotWorkChoiceTexts {
  const bot = isWorkerSession(sessionId, orchestrationDb) ? null : botOfSession(bots, sessionId)
  return botWorkChoiceTexts(bot ? bots.workChoices(bot) : BOT_WORK_CHOICE_DEFAULTS)
}
