// `orca question …` and `orca note …`: what an agent writes for its owner. The host verifies the calling agent;
// a hand-typed agent's call is traced from this process's id.
import type { OwnerMessage, OwnerMessageKind } from '#shared/owner-messages/owner-message'
import { RuntimeClientError } from '../runtime/connection/types'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { askRepliesFromFlags } from '../bots/bot-item-ask-flags'

/** A question's words come in --context, as the owner's Inbox always took them, or in --body. */
async function bodyOf(
  kind: OwnerMessageKind,
  { flags, cwd }: Pick<HandlerContext, 'flags' | 'cwd'>
): Promise<string | undefined> {
  const body = await readTextOrFileFlag(flags, cwd, 'body', false)
  if (kind === 'note') {
    return body
  }
  const context = await readTextOrFileFlag(flags, cwd, 'context', false)
  if (context !== undefined && body !== undefined) {
    throw new RuntimeClientError('invalid_argument', 'Use either --context or --body, not both')
  }
  return context ?? body
}

function optional(name: string, value: unknown): Record<string, unknown> {
  return value === undefined ? {} : { [name]: value }
}

function formatMessage(message: OwnerMessage): string {
  return `${message.id}  ${message.state}  ${message.title}`
}

function formatListed(message: OwnerMessage): string {
  return message.answerText === null
    ? formatMessage(message)
    : `${formatMessage(message)}\n  Answer: ${message.answerText}`
}

function handlersFor(kind: OwnerMessageKind): Record<string, CommandHandler> {
  const repliesOf = (flags: HandlerContext['flags']) =>
    kind === 'question' ? askRepliesFromFlags(flags) : undefined
  return {
    [`${kind} add`]: async (context) => {
      const { client, flags, json } = context
      const title = getRequiredStringFlag(flags, 'title')
      const replies = repliesOf(flags)
      const response = await client.call<{ message: OwnerMessage }>('ownerMessages.add', {
        kind,
        title,
        ...optional('body', await bodyOf(kind, context)),
        ...optional('replies', replies),
        callerProcessId: process.pid
      })
      printResult(response, json, ({ message }) => message.id)
    },
    [`${kind} update`]: async (context) => {
      const { client, flags, json } = context
      const replies = repliesOf(flags)
      const response = await client.call<{ message: OwnerMessage }>('ownerMessages.update', {
        kind,
        id: getRequiredStringFlag(flags, 'id'),
        ...optional('title', getOptionalStringFlag(flags, 'title')),
        ...optional('body', await bodyOf(kind, context)),
        ...optional('replies', replies),
        callerProcessId: process.pid
      })
      printResult(response, json, ({ message }) => formatMessage(message))
    },
    [`${kind} remove`]: async ({ client, flags, cwd, json }) => {
      const note =
        kind === 'question' ? await readTextOrFileFlag(flags, cwd, 'note', false) : undefined
      const response = await client.call<{ message: OwnerMessage }>('ownerMessages.remove', {
        kind,
        id: getRequiredStringFlag(flags, 'id'),
        ...optional('note', note),
        callerProcessId: process.pid
      })
      printResult(response, json, ({ message }) => formatMessage(message))
    },
    [`${kind} list`]: async ({ client, flags, json }) => {
      const response = await client.call<{ messages: OwnerMessage[] }>('ownerMessages.list', {
        kind,
        ...(flags.has('all') ? { all: true } : {}),
        callerProcessId: process.pid
      })
      printResult(response, json, ({ messages }) =>
        messages.length === 0 ? `No ${kind}s.` : messages.map(formatListed).join('\n')
      )
    }
  }
}

export const OWNER_MESSAGE_HANDLERS = { ...handlersFor('question'), ...handlersFor('note') }
