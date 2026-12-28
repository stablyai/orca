// `orca question …` and `orca note …`: what an agent writes for its owner. The host verifies the calling agent;
// a hand-typed agent's call is traced from this process's id.
import type { OwnerMessage, OwnerMessageKind } from '#shared/owner-messages/owner-message'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'

function handlersFor(kind: OwnerMessageKind): Record<string, CommandHandler> {
  return {
    [`${kind} add`]: async ({ client, flags, cwd, json }) => {
      const title = getRequiredStringFlag(flags, 'title')
      const body = await readTextOrFileFlag(flags, cwd, 'body', false)
      const response = await client.call<{ message: OwnerMessage }>('ownerMessages.add', {
        kind,
        title,
        ...(body === undefined ? {} : { body }),
        callerProcessId: process.pid
      })
      printResult(response, json, ({ message }) => message.id)
    },
    [`${kind} list`]: async ({ client, json }) => {
      const response = await client.call<{ messages: OwnerMessage[] }>('ownerMessages.list', {
        kind,
        callerProcessId: process.pid
      })
      printResult(response, json, ({ messages }) =>
        messages.length === 0
          ? `No open ${kind}s.`
          : messages.map((message) => `${message.id}  ${message.title}`).join('\n')
      )
    },
    [`${kind} remove`]: async ({ client, flags, json }) => {
      const response = await client.call<{ id: string }>('ownerMessages.remove', {
        kind,
        id: getRequiredStringFlag(flags, 'id'),
        callerProcessId: process.pid
      })
      printResult(response, json, ({ id }) => `${id} removed`)
    }
  }
}

export const OWNER_MESSAGE_HANDLERS = { ...handlersFor('question'), ...handlersFor('note') }
