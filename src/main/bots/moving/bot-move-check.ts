// Before a move: both computers say what stands in the way, and the old one what goes along.
import type { BotMoveCheck } from '#shared/bots/moving/bot-move'
import type { BotMoveStartInput } from '#shared/bots/moving/bot-move-params'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { askBotMovePeer, botMoveProblemOf } from './bot-move-endpoint'
import type { BotMovePeerReply } from './bot-move-peer-replies'

export type CheckedBotMove = BotMoveCheck & {
  source?: BotMovePeerReply<'from-check'>
  target?: BotMovePeerReply<'to-check'>
}

function sameSchemas(a: Record<string, number>, b: Record<string, number>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every((key) => a[key] === b[key])
}

export async function checkBotMove(
  runtime: OrcaRuntimeService,
  { botId, from, to }: Pick<BotMoveStartInput, 'botId' | 'from' | 'to'>
): Promise<CheckedBotMove> {
  const refuse = (error: unknown, side: 'from' | 'to'): CheckedBotMove => ({
    problems: [botMoveProblemOf(error, side)],
    contents: null,
    leftovers: []
  })
  // The target's kind decides which schedules stay off; its agents are asked after the bot is known.
  let target: BotMovePeerReply<'to-check'>
  try {
    target = await askBotMovePeer(runtime, to, { action: 'to-check', agent: 'claude' })
  } catch (error) {
    return refuse(error, 'to')
  }
  let source: BotMovePeerReply<'from-check'>
  try {
    source = await askBotMovePeer(runtime, from, {
      action: 'from-check',
      botId,
      targetPlatform: target.platform
    })
  } catch (error) {
    return refuse(error, 'from')
  }
  if (source.settings.agent !== 'claude') {
    try {
      const { agent } = source.settings
      target = await askBotMovePeer(runtime, to, { action: 'to-check', agent })
    } catch (error) {
      return refuse(error, 'to')
    }
  }
  return {
    problems: [
      ...source.problems,
      ...target.problems,
      // A computer with its bots off has no stores to compare.
      ...(target.problems.some(({ code }) => code === 'bots-off') ||
      sameSchemas(source.rowSchemas, target.rowSchemas)
        ? []
        : [{ code: 'store-mismatch' as const, side: 'to' as const }])
    ],
    contents: source.contents,
    leftovers: source.leftovers,
    source,
    target
  }
}
