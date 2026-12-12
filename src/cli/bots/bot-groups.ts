import { randomUUID } from 'node:crypto'
import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import type {
  BotGroupCreate,
  BotGroupSend,
  BotGroupUpdate
} from '../../shared/bots/bot-group-command-schemas'
import {
  readBotGroupTranscript,
  type BotGroupTranscript,
  type ReadRoom
} from '../../shared/bots/bot-group-transcript'
import type { z } from 'zod'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import {
  getOptionalPositiveIntegerFlag,
  getPresentNonBlankStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { isRequestUnsent } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import {
  formatBotGroup,
  formatBotGroupDetails,
  formatBotGroupTranscript,
  type CliGroupTranscript
} from './bot-group-format'
import { callBots, findBot, selectBot, type BotsListResult } from './bot'

type GroupResult = { group: BotGroup }
type GroupSelection = Awaited<ReturnType<typeof findGroup>>
type GroupUpdate = Pick<z.input<typeof BotGroupUpdate>, 'name' | 'botIds'>

const listGroups = (client: HandlerContext['client']) =>
  callBots<{ groups: BotGroup[] }>(client, 'bots.groups.list')

async function findGroup({ flags, client }: HandlerContext) {
  const selector = getRequiredStringFlag(flags, 'group').trim()
  const listing = await listGroups(client)
  const { groups } = listing.result
  const key = selector.toLowerCase()
  const group = groups.find((candidate) => candidate.id === selector)
  const matches = group
    ? [group]
    : groups.filter((candidate) => candidate.name.toLowerCase() === key)
  if (matches.length !== 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      matches.length === 0
        ? `No group matches ${JSON.stringify(selector)}. Run \`orca bot group list\` for group IDs.`
        : `More than one group matches ${JSON.stringify(selector)}. Pass a group ID from \`orca bot group list\`.`
    )
  }
  return { ...listing, result: { group: matches[0]! } }
}

function getThreadId({ flags }: HandlerContext, group: BotGroup, required = false) {
  const threadId = required
    ? getRequiredStringFlag(flags, 'thread').trim()
    : getPresentNonBlankStringFlag(flags, 'thread')
  if (threadId && !group.threads?.some((thread) => thread.id === threadId)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `This group has no thread ${JSON.stringify(threadId)}. Run \`orca bot group show\` with the group ID.`
    )
  }
  return threadId
}

function callGroup<TResult>(
  { client }: HandlerContext,
  selection: GroupSelection,
  method: string,
  fields?: Record<string, unknown>
) {
  return client.call<TResult>(
    method,
    { groupId: selection.result.group.id, ...fields },
    { preflightRuntimeId: selection._meta.runtimeId }
  )
}

async function updateGroup(
  context: HandlerContext,
  selection: GroupSelection,
  fields: GroupUpdate
) {
  const result = await callGroup<GroupResult>(context, selection, 'bots.groups.update', {
    revision: selection.result.group.revision,
    ...fields
  })
  printResult(result, context.json, ({ group }) => formatBotGroup(group))
}

function editGroupMember(action: 'add' | 'remove'): CommandHandler {
  return async (context) => {
    const selector = getRequiredStringFlag(context.flags, 'bot')
    const selection = await findGroup(context)
    const { group } = selection.result
    const members = group.members.map((member) => member.botId)
    const botId = members.includes(selector)
      ? selector
      : (await findBot(context.client, selector)).id
    if (members.includes(botId) === (action === 'add')) {
      printResult(
        selection,
        context.json,
        ({ group: current }) =>
          `${formatBotGroup(current)}\n${action === 'add' ? 'Bot is already a member.' : 'Bot is already outside this group.'}`
      )
      return
    }
    const botIds = action === 'add' ? [...members, botId] : members.filter((id) => id !== botId)
    if (botIds.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Keep at least one bot from this host in the group.'
      )
    }
    await updateGroup(context, selection, { botIds })
  }
}

export const BOT_GROUP_HANDLERS: Record<string, CommandHandler> = {
  'bot group list': async ({ client, json }) => {
    const result = await listGroups(client)
    printResult(result, json, ({ groups }) =>
      groups.length ? groups.map(formatBotGroup).join('\n') : 'No group chats.'
    )
  },
  'bot group show': async (context) => {
    const result = await findGroup(context)
    const bots = context.json
      ? []
      : (await callBots<BotsListResult>(context.client, 'bots.list')).result.bots
    printResult(result, context.json, ({ group }) => formatBotGroupDetails(group, bots))
  },
  'bot group create': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const selectors = getRepeatedStringFlag(flags, 'bot').map((selector) => selector.trim())
    if (!selectors.length || selectors.some((selector) => !selector)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass at least one bot with --bot <name-or-id>.'
      )
    }
    const {
      result: { bots }
    } = await callBots<BotsListResult>(client, 'bots.list')
    const params: z.input<typeof BotGroupCreate> = {
      name,
      botIds: selectors.map((selector) => selectBot(bots, selector).id)
    }
    const result = await callBots<GroupResult>(client, 'bots.groups.create', params)
    printResult(result, json, ({ group }) => `Created ${formatBotGroup(group)}`)
  },
  'bot group rename': async (context) => {
    const name = getRequiredStringFlag(context.flags, 'name')
    const selection = await findGroup(context)
    await updateGroup(context, selection, { name })
  },
  'bot group add-member': editGroupMember('add'),
  'bot group remove-member': editGroupMember('remove'),
  'bot group read': async (context) => {
    const before = getOptionalPositiveIntegerFlag(context.flags, 'before')
    const selection = await findGroup(context)
    const threadId = getThreadId(context, selection.result.group)
    const read: ReadRoom = async (params) =>
      (
        await callGroup<BotGroupTranscript>(context, selection, 'bots.groups.read', {
          threadId,
          ...params
        })
      ).result
    const page = await readBotGroupTranscript(read, null, before)
    const result: CliGroupTranscript = {
      ...page,
      ...(page.hasEarlier ? { nextBeforeSequence: page.messages[0]?.sequence } : {})
    }
    printResult({ ...selection, result }, context.json, formatBotGroupTranscript)
  },
  'bot group send': async (context) => {
    const { flags, cwd, json } = context
    const text = (await readTextOrFileFlag(flags, cwd, 'text', true)) ?? ''
    const messageId = getPresentNonBlankStringFlag(flags, 'message-id') ?? randomUUID()
    const selection = await findGroup(context)
    const { group } = selection.result
    const params: Omit<z.input<typeof BotGroupSend>, 'groupId'> = {
      threadId: getThreadId(context, group),
      revision: group.revision,
      messageId,
      text
    }
    const result = await callGroup<{ message: BotGroupMessage }>(
      context,
      selection,
      'bots.groups.send',
      params
    ).catch((error: unknown) => {
      if (
        error instanceof RuntimeClientError &&
        !(error instanceof RuntimeRpcFailureError) &&
        !isRequestUnsent(error)
      ) {
        throw new RuntimeClientError(
          error.code,
          `${error.message} To retry the same message, pass --message-id ${messageId}.`,
          { messageId, cause: error.data }
        )
      }
      throw error
    })
    printResult(
      result,
      json,
      ({ message }) => `Sent message ${message.id} (sequence ${message.sequence}).`
    )
  },
  'bot group new-thread': async (context) => {
    const selection = await findGroup(context)
    const result = await callGroup<GroupResult & { threadId: string }>(
      context,
      selection,
      'bots.groups.newThread'
    )
    printResult(result, context.json, ({ threadId }) => `Created thread ${threadId}.`)
  },
  'bot group rename-thread': async (context) => {
    const title = getRequiredStringFlag(context.flags, 'name')
    const selection = await findGroup(context)
    const threadId = getThreadId(context, selection.result.group, true)
    const result = await callGroup<GroupResult>(context, selection, 'bots.groups.renameThread', {
      threadId,
      title
    })
    printResult(result, context.json, ({ group }) => {
      const thread = group.threads?.find(({ id }) => id === threadId)
      return `Renamed thread ${threadId} to ${JSON.stringify(thread?.title ?? title)}.`
    })
  },
  'bot group stop': async (context) => {
    const selector = getPresentNonBlankStringFlag(context.flags, 'bot')
    const selection = await findGroup(context)
    const { group } = selection.result
    const threadId = getThreadId(context, group)
    const botId = selector ? (await findBot(context.client, selector)).id : undefined
    if (botId && !group.members.some((member) => member.botId === botId)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'That bot is not a local member of this group.'
      )
    }
    const result = await callGroup<{ results: unknown[] }>(context, selection, 'bots.groups.stop', {
      threadId,
      botId
    })
    printResult(
      result,
      context.json,
      ({ results }) => `Requested stop for ${results.length} local group members.`
    )
  },
  'bot group delete': async (context) => {
    const selection = await findGroup(context)
    const { group } = selection.result
    const result = await callGroup<{ deleted: true }>(context, selection, 'bots.groups.delete')
    printResult(result, context.json, () => `Deleted group ${group.name} (${group.id}).`)
  }
}
