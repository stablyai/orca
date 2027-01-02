// Tidy-up over RPC: its state and last summary for Settings and the phone, Tidy now, and Undo of the
// last one, which reverts that run's one History row.
import { botTidyUp, type BotTidyUpView } from '#shared/bots/soul-memory/bot-tidy-up'
import { BotTidyUpAct, BotTidyUpUndo } from '#shared/rpc-contract/bots-look-around-params'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import { tidyUpState } from '../../../../../bots/soul-memory/bot-memory-tidy-up'
import { tidyUpTurnedOff } from '../../../../../bots/soul-memory/bot-memory-tidy-up-failures'
import { runtimeTidyUpRunner } from '../../../../../bots/soul-memory/bot-memory-tidy-up-runtime'
import { botRunFailure } from '../../../../../bots/runs/bot-run-failure-code'
import { FULL_ACCESS_SCOPED } from '../../../callers/rpc-method-callers'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../../core'

function botById(context: RpcContext, botId: string) {
  context.runtime.parts.bots.records.assertEnabled()
  const bot = context.runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new InvalidArgumentError('bot_not_found')
  }
  return bot
}

function botTidyUpView(context: RpcContext, botId: string): BotTidyUpView {
  const bot = botById(context, botId)
  const { runtime } = context
  const setting = botTidyUp(bot)
  const state = tidyUpState(runtime.parts.bots.lookAround.get(bot.id))
  const lastRun = state.runs.at(-1)
  const rowId = state.last?.rowId
  // From what history holds in memory, never waiting on the disk: before the bot's history was read,
  // say not undone, read it once, and have the view read again then.
  let undone = false
  if (rowId != null) {
    const known = runtime.parts.bots.records.memory.undoneKnown(bot.id, rowId)
    if (known === undefined) {
      runtime.parts.bots.records.memory.whenUndoneKnown(bot.id, () =>
        runtime.parts.bots.notifyBotsChanged({ botIds: [bot.id], kinds: ['lookAround'] })
      )
    }
    undone = known === true
  }
  const error = lastRun?.endedAt !== undefined ? (lastRun.error ?? null) : null
  const turnedOff = tidyUpTurnedOff(state, bot)
  return {
    setting,
    last: state.last ? { ...state.last, undone } : null,
    // A Tidy now waiting for its turn shows as running too, so it never looks ignored.
    running:
      (lastRun !== undefined && lastRun.endedAt === undefined) ||
      runtimeTidyUpRunner(runtime).slots.waitingNow(bot.id),
    turnedOff,
    ...(turnedOff ? { turnedOffFailure: botRunFailure(turnedOff) } : {}),
    error,
    ...(error ? { failure: botRunFailure(error) } : {})
  }
}

export const BOT_TIDY_UP_METHODS = [
  defineMethod({
    name: 'bots.tidyUp.get',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: FULL_ACCESS_SCOPED },
    params: BotTidyUpAct,
    handler: (params, context) => ({ tidyUp: botTidyUpView(context, params.botId) })
  }),
  defineMethod({
    name: 'bots.tidyUp.now',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: FULL_ACCESS_SCOPED },
    params: BotTidyUpAct,
    handler: (params, context) => {
      botById(context, params.botId)
      const outcome = runtimeTidyUpRunner(context.runtime).tidyNow(params.botId)
      if ('refused' in outcome) {
        throw new InvalidArgumentError(`tidy_now_${outcome.refused}`)
      }
      return outcome
    }
  }),
  defineMethod({
    name: 'bots.tidyUp.undo',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: FULL_ACCESS_SCOPED },
    params: BotTidyUpUndo,
    handler: async (params, context) => {
      const bot = botById(context, params.botId)
      // A summary the client shows that a newer run has since replaced: it reloads, undoes nothing.
      if (
        tidyUpState(context.runtime.parts.bots.lookAround.get(bot.id)).last?.rowId !== params.rowId
      ) {
        throw new InvalidArgumentError('tidy_up_stale')
      }
      const undone = await context.runtime.parts.bots.records.memory.undo(
        bot.id,
        botHomeFolder(bot),
        params.rowId
      )
      return { undone, tidyUp: botTidyUpView(context, bot.id) }
    }
  })
]
