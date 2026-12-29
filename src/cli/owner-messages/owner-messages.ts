import type { OwnerMessage, OwnerMessageKind } from '#shared/owner-messages/owner-message'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'

const caller = (client: { isRemote: boolean }): { callerProcessId?: number } =>
  client.isRemote ? {} : { callerProcessId: process.pid }

function handlersFor(kind: OwnerMessageKind): Record<string, CommandHandler> {
  return {
    [`${kind} add`]: async ({ client, flags, cwd, json }) => {
      const title = getRequiredStringFlag(flags, 'title')
      const body = await readTextOrFileFlag(flags, cwd, 'body', false)
      const response = await client.call<{ message: OwnerMessage }>('ownerMessages.add', {
        kind,
        title,
        ...(body === undefined ? {} : { body }),
        ...caller(client)
      })
      printResult(response, json, ({ message }) => message.id)
    },
    [`${kind} list`]: async ({ client, json }) => {
      const response = await client.call<{ messages: OwnerMessage[] }>('ownerMessages.list', {
        kind,
        ...caller(client)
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
        ...caller(client)
      })
      printResult(response, json, ({ id }) => `${id} removed`)
    }
  }
}

export const OWNER_MESSAGE_HANDLERS = { ...handlersFor('question'), ...handlersFor('note') }
