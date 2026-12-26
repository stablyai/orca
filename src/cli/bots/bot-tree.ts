import type { BotTreeResult } from '../../shared/bots/bot-tree'
import { getPresentStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, type BotsListResult } from './bot'
import { formatBotTree } from './bot-tree-format'

export const BOT_TREE_HANDLERS: Record<string, CommandHandler> = {
  'bot tree': async ({ flags, client, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const all = flags.has('all')
    if (selector && all) {
      throw new RuntimeClientError('invalid_argument', 'Pass --bot or --all, not both.')
    }
    let botId: string | undefined
    if (selector) {
      const { result } = await callBots<BotsListResult>(client, 'bots.list')
      const byId = result.bots.filter((bot) => bot.id === selector)
      const matches = byId.length
        ? byId
        : result.bots.filter((bot) => bot.name.toLowerCase() === selector.toLowerCase())
      if (matches.length !== 1) {
        throw new RuntimeClientError(
          'invalid_argument',
          matches.length === 0
            ? `No bot named ${selector}`
            : `Several bots are named ${selector}. Pass one id: ${matches.map((bot) => bot.id).join(', ')}`
        )
      }
      botId = matches[0]!.id
    }
    const full = flags.has('full')
    const result = await callBots<BotTreeResult>(client, 'bots.tree', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(all ? { all } : {}),
      ...(flags.has('active') ? { active: true } : {}),
      ...(flags.has('orphans') ? { orphans: true } : {}),
      ...(full ? { full } : {})
    })
    printResult(result, json, (tree) => formatBotTree(tree, { full }))
  }
}
