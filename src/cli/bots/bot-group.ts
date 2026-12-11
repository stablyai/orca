import type { BotGroupDisplayPlacement } from '../../shared/bots/bot-group-display-placement'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

export const BOT_GROUP_HANDLERS: Record<string, CommandHandler> = {
  'bot group reparent': async ({ flags, client, json }) => {
    const groupId = getRequiredStringFlag(flags, 'group')
    const messageId = getRequiredStringFlag(flags, 'message')
    const threadId = getPresentStringFlag(flags, 'thread')
    const parent = getPresentStringFlag(flags, 'parent')
    const operationId = getPresentStringFlag(flags, 'operation')
    const root = flags.get('root')
    if (root !== undefined && root !== true) {
      throw new RuntimeClientError('invalid_argument', '--root takes no value.')
    }
    let displayPlacement: BotGroupDisplayPlacement
    if (parent && !root) {
      displayPlacement = {
        kind: 'attach',
        messageId: parent,
        ...(operationId ? { operationId } : {})
      }
    } else if (root && !parent && !operationId) {
      displayPlacement = { kind: 'root' }
    } else {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass --root or --parent with an optional --operation.'
      )
    }
    const result = await client.call<{ ok: true }>('bots.groups.reparent', {
      groupId,
      messageId,
      ...(threadId ? { threadId } : {}),
      displayPlacement
    })
    printResult(result, json, () => 'Moved the message.')
  }
}
