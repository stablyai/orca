import { randomUUID } from 'node:crypto'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { readMessageText } from '../slack/slack-action-args'

export const BOT_ROOM_POST_HANDLERS: Record<string, CommandHandler> = {
  'bot room-post': async ({ flags, client, json, cwd }) => {
    const room = getRequiredStringFlag(flags, 'room')
    const name = getRequiredStringFlag(flags, 'as')
    const text = await readMessageText(flags, cwd, true)
    const { groups } = (await client.call('bots.groups.list')).result
    const byId = groups.filter((group) => group.id === room)
    const found = byId.length ? byId : groups.filter((group) => group.name === room)
    if (found.length !== 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        found.length
          ? `Several rooms are named ${JSON.stringify(room)}. Pass one id: ${found.map(({ id }) => id).join(', ')}`
          : `No room ${JSON.stringify(room)}. Rooms: ${groups.map((group) => group.name).join(', ') || 'none'}`
      )
    }
    const result = await client.call('bots.groups.postExternal', {
      groupId: found[0].id,
      messageId: randomUUID(),
      name,
      text
    })
    printResult(result, json, () => `Posted in ${found[0].name}.`)
  }
}
