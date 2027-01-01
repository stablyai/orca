import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot-client'

export const BOT_CHANGE_HANDLERS: Record<string, CommandHandler> = {
  'bot change': async ({ flags, client, json }) => {
    const file = getOptionalStringFlag(flags, 'file')
    if (file !== 'soul' && file !== 'memory') {
      throw new RuntimeClientError('invalid_argument', 'Say what to change: soul or memory')
    }
    const old = getOptionalStringFlag(flags, 'old') ?? ''
    const next = getOptionalStringFlag(flags, 'new') ?? ''
    if (old === next) {
      throw new RuntimeClientError('invalid_argument', 'Pass --old, --new, or both')
    }
    const result = await callBots<'bots.wishes.ask', Record<string, unknown>>(
      client,
      'bots.wishes.ask',
      {
        file,
        old,
        next,
        title: getRequiredStringFlag(flags, 'title'),
        why: getRequiredStringFlag(flags, 'why'),
        requestId: getOptionalStringFlag(flags, 'request')
      }
    )
    printResult(result, json, (value) => {
      if (value.kind === 'allowed') {
        // A line taken out of MEMORY.md by hand is put back when the turn ends.
        const how =
          file === 'memory' && old
            ? `take each old line out with \`orca bot memory forget --fact '<its words>'\`${next ? ', then add the new one to MEMORY.md yourself' : ''}`
            : `change ${file.toUpperCase()}.md yourself`
        return `Nothing was saved. Whoever asked may change you, so ${how}.`
      }
      const who = value.approvers.join(' or ') || 'your owner or an Admin'
      return `${value.again ? 'Already asked for' : 'Asked for'}, not saved. It waits for a yes from ${who}. Orca saves it then and tells you here. Don’t change the file yourself.`
    })
  }
}
