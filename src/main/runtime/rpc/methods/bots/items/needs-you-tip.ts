// What a Needs you write prints under its item.
import type { BotItemAsk } from '#shared/bots/items/bot-item-ask'
import { botItemAskAdvice } from '#shared/bots/items/bot-item-ask-advice'
import { botWorkChoiceTexts } from '#shared/bots/settings/bot-work-choice-texts'
import type { RpcContext } from '../../../core'
import { prepareBotWorkIntroTip } from '../work-intro'
import type { BotItemWriter } from './items-caller'
import type { writeResult } from './write-support'

type WriteResult = Awaited<ReturnType<typeof writeResult>>

/** Tips back to the bot: its ask may be hard to read (it is already posted as written), and once, that
 *  its owner can have questions in the chat instead. */
export async function withNeedsYouTip(
  { runtime }: Pick<RpcContext, 'runtime'>,
  writer: BotItemWriter,
  result: WriteResult,
  asked: { comment?: string; ask?: BotItemAsk; wrote: boolean }
): Promise<WriteResult> {
  if (result.advice) {
    return result
  }
  const posted = result.eventId !== null && asked.wrote
  const wording = posted ? botItemAskAdvice(asked) : null
  const { needsYouTip: tip } = botWorkChoiceTexts(
    runtime.parts.bots.records.workChoices(writer.bot)
  ).questions
  // `slackQuestion` already says who asks; the chat tip next to it would contradict it.
  const told = tip && result.slackQuestion
  const advice = told ? null : posted && tip ? { codes: [], tip } : wording
  const asks = posted && !wording?.codes.some((code) => code === 'no_ask' || code === 'no_question')
  const intro = asks ? await prepareBotWorkIntroTip(runtime, () => writer, 'questions') : null
  return {
    ...result,
    ...(advice ? { advice } : {}),
    ...(intro?.take() ? { intro: intro.tip } : {})
  }
}
