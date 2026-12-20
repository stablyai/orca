// `orca group notify`: posts a display-only notice to a bot group without waking any bots (#72294).

import { randomUUID } from 'node:crypto'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import type { BotGroupMessage } from '../../shared/bots/bot-group'

type GroupNotifyResult = {
  message: BotGroupMessage
  deduped: boolean
}

export const GROUP_HANDLERS: Record<string, CommandHandler> = {
  'group notify': async ({ flags, client, cwd, json }) => {
    const groupId = getRequiredStringFlag(flags, 'group')
    const threadId = getPresentStringFlag(flags, 'thread')
    const text = await readTextOrFileFlag(flags, cwd, 'text', true)
    if (!text || !text.trim()) {
      throw new RuntimeClientError('invalid_argument', 'Missing --text or --text-file')
    }
    const id = getPresentStringFlag(flags, 'id') ?? randomUUID()
    const label = getOptionalStringFlag(flags, 'label')
    const result = await client.call<GroupNotifyResult>('bots.groups.notify', {
      ...callerChat(),
      groupId,
      ...(threadId ? { threadId } : {}),
      id,
      text,
      ...(label ? { label } : {})
    })
    printResult(result, json, (value) =>
      value.deduped
        ? `Already notified group ${value.message.groupId} (${id}).`
        : `Posted notice (${id}) to group ${value.message.groupId}.`
    )
  }
}
