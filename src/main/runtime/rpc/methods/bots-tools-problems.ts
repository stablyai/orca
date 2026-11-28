// bots.tools.problems / cancelProblems: the check that starts a bot's servers, shared by the
// windows that ask under the same settings, each of which lets go of only its own request.
import {
  BotToolProblems,
  BotToolProblemsCancel
} from '../../../../shared/rpc-contract/bots-tools-params'
import {
  botToolHealthCheckKey,
  cancelBotToolHealthChecks,
  sharedBotToolHealthCheck
} from '../../../bots/bot-tool-health-checks'
import { botShareScopedView } from '../../../bots/team-share/bot-share-scoped-view'
import { codexCheckAdmission } from '../../../bots/bot-tools-codex-args'
import { botToolProblems } from '../../../bots/bot-tools-host'
import { defineMethod, sharedByBot } from '../core'
import { botToolsHome, scrubBotToolSecrets } from './bots-tools'
import { targetBot } from './bots-tools-target'
import { problemsClient } from './problems-client'

export const BOT_TOOL_PROBLEM_METHODS = [
  defineMethod({
    name: 'bots.tools.problems',
    ...sharedByBot('workspace'),
    params: BotToolProblems,
    handler: async (params, context) => {
      const bot = targetBot(params, context)
      const remote = params.scope === 'remote'
      // Admitted under the Arguments in force now: a request after a change never joins a check
      // that runs with the old ones, and its answer names the ones it ran with.
      const admitted = codexCheckAdmission(bot.agent, context.runtime.requireStore().getSettings())
      const problems = await sharedBotToolHealthCheck(
        bot.id,
        botToolHealthCheckKey(bot.agent, remote, admitted.checkBasis),
        problemsClient(context, params.requestId),
        context.signal,
        async (signal) => {
          await scrubBotToolSecrets(context.runtime, bot)
          const home = await botToolsHome(context.runtime, bot, admitted.chatArgs)
          return botToolProblems(home, { remote, signal })
        }
      )
      return {
        problems: botShareScopedView(context)?.['bots.tools.problems'](problems) ?? problems,
        checkBasis: admitted.checkBasis
      }
    }
  }),
  defineMethod({
    name: 'bots.tools.cancelProblems',
    ...sharedByBot('workspace'),
    params: BotToolProblemsCancel,
    handler: (params, context) => {
      // Only this window's request lets go; another window's check of the bot keeps running.
      cancelBotToolHealthChecks(
        targetBot(params, context).id,
        problemsClient(context, params.requestId)
      )
      return { cancelled: true }
    }
  })
] as const
