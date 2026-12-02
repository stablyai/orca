// `orca bot item …`: a bot's items over `bots.items.*`. Writes run from the bot's own chat, which the
// host checks.
import { z } from 'zod'
import {
  BOT_ITEM_PRIORITIES,
  BOTS_ITEM_PRIORITY_RUNTIME_CAPABILITY,
  type BotItemPriority,
  type BotItemStatus
} from '../../shared/bots/bot-items'
import { BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY } from '../../shared/bots/bot-item-version-capability'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import { printResult } from '../output/command-result-output'
import {
  botItemJsonView,
  type BotItemsView,
  botItemStatusFlagWords,
  botItemStatusFromCli
} from './bot-item-cli-status'
import { RuntimeClientError } from '../runtime/connection/types'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots, findBot } from './bot'
import { botItemAskAdviceWithout } from '../../shared/bots/bot-item-ask-advice'
import { botItemAskFromFlags, botItemAskParams } from './bot-item-ask-flags'
import { BOT_ITEM_ASK_BOOLEAN_FLAGS } from '../specs/bot-items'
import {
  formatBotItemList,
  formatBotItemShow,
  formatBotItemWrite,
  type BotItemListView,
  type BotItemShowView,
  type BotItemWriteView
} from './bot-items-format'
import { resolveCallerFilePath } from '../arguments/caller-file-path'

type Flags = HandlerContext['flags']
type ItemCapabilityRequirement = { capability: string; message: string }
const ItemVersionHostStatus = z.object({ capabilities: z.array(z.string()).optional() })

function statusFlag(value: string): BotItemStatus {
  const known = botItemStatusFromCli(value)
  if (!known) {
    throw new RuntimeClientError('invalid_argument', `--status takes ${botItemStatusFlagWords()}`)
  }
  return known
}

function itemPriorityFlag(flags: HandlerContext['flags']): { priority?: BotItemPriority } {
  const value = getOptionalStringFlagAllowingEmpty(flags, 'priority')
  if (value === undefined) {
    return {}
  }
  const priority = BOT_ITEM_PRIORITIES.find((entry) => entry === value)
  if (!priority) {
    throw new RuntimeClientError('invalid_argument', '--priority takes urgent, high, normal or low')
  }
  return { priority }
}

/** --json prints statuses by their CLI names; the text formats name them in words. */
function print<T extends BotItemsView>(
  response: RuntimeRpcSuccess<T>,
  json: boolean,
  format: (value: T) => string
): void {
  if (json) {
    printResult({ ...response, result: botItemJsonView(response.result) }, true, () => '')
    return
  }
  printResult(response, false, format)
}

function itemCapabilitySelection(
  request: Record<string, unknown>,
  requirements: readonly ItemCapabilityRequirement[]
) {
  return {
    paramsForStatus: (raw: unknown) => {
      const status = ItemVersionHostStatus.safeParse(raw)
      if (!status.success) {
        throw new RuntimeClientError(
          'invalid_runtime_response',
          'The Orca host returned an invalid status response.'
        )
      }
      for (const { capability, message } of requirements) {
        if (!status.data.capabilities?.includes(capability)) {
          throw new RuntimeClientError('incompatible_runtime', message)
        }
      }
      return request
    }
  }
}

const PRIORITY_REQUIREMENT = {
  capability: BOTS_ITEM_PRIORITY_RUNTIME_CAPABILITY,
  message: 'This Orca host does not support item priorities. Update Orca on that host.'
}

async function write(
  { client, json, flags }: HandlerContext,
  method: string,
  params: Record<string, unknown> & { expectedVersion?: number }
): Promise<void> {
  const request = { ...callerChat(), ...params }
  const requirements: ItemCapabilityRequirement[] = []
  if (params.expectedVersion !== undefined) {
    requirements.push({
      capability: BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY,
      message:
        'This Orca host cannot check an item version before writing. Update Orca on that host.'
    })
  }
  if (params.priority !== undefined) {
    requirements.push(PRIORITY_REQUIREMENT)
  }
  const result =
    requirements.length === 0
      ? await callBots<BotItemWriteView>(client, method, request)
      : await client.call<BotItemWriteView>(method, request, {
          requestSelection: itemCapabilitySelection(request, requirements)
        })
  const { advice, ...view } = result.result
  // Context read from --comment-file already follows the long-context tip; only the CLI knows.
  const kept =
    advice && flags.has('comment-file') ? botItemAskAdviceWithout(advice, 'long_context') : advice
  print({ ...result, result: kept ? { ...view, advice: kept } : view }, json, formatBotItemWrite)
}

function itemId(flags: Flags): string {
  return getRequiredStringFlag(flags, 'id')
}

function optional(name: string, value: string | undefined): Record<string, string> {
  return value === undefined ? {} : { [name]: value }
}

/** `--file`, each resolved against the caller's folder: the host copies them from its own disk. */
function files(flags: Flags, cwd: string): { files?: string[] } {
  const paths = getRepeatedStringFlag(flags, 'file').map((path) => resolveCallerFilePath(path, cwd))
  return paths.length > 0 ? { files: paths } : {}
}

export const BOT_ITEM_HANDLERS: Record<string, CommandHandler> = {
  'bot item add': async (ctx) => {
    const { flags, cwd } = ctx
    const status = getOptionalStringFlag(flags, 'status')
    const links = getRepeatedStringFlag(flags, 'link')
    await write(ctx, 'bots.items.add', {
      title: getRequiredStringFlag(flags, 'title'),
      ...optional('description', await readTextOrFileFlag(flags, cwd, 'description', false)),
      ...optional('doneMeans', await readTextOrFileFlag(flags, cwd, 'done-means', false)),
      ...(status ? { status: statusFlag(status) } : {}),
      ...itemPriorityFlag(flags),
      ...(links.length > 0 ? { links } : {}),
      ...optional('forBot', getOptionalStringFlag(flags, 'for')),
      ...optional('chat', getOptionalStringFlag(flags, 'chat'))
    })
  },
  'bot item set': async (ctx) => {
    const { flags, cwd } = ctx
    const status = getOptionalStringFlag(flags, 'status')
    const expectedVersion = getOptionalPositiveIntegerFlag(flags, 'expected-version')
    if (flags.has('expected-version') && expectedVersion === undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--expected-version needs a positive integer.'
      )
    }
    const ask = botItemAskFromFlags(ctx, BOT_ITEM_ASK_BOOLEAN_FLAGS)
    const comment = await readTextOrFileFlag(flags, cwd, 'comment', false)
    await write(ctx, 'bots.items.set', {
      item: itemId(flags),
      ...(expectedVersion === undefined ? {} : { expectedVersion }),
      ...optional('title', getOptionalStringFlag(flags, 'title')),
      ...optional('description', await readTextOrFileFlag(flags, cwd, 'description', false)),
      ...optional('doneMeans', await readTextOrFileFlag(flags, cwd, 'done-means', false)),
      ...(status ? { status: statusFlag(status) } : {}),
      ...itemPriorityFlag(flags),
      ...optional('note', await readTextOrFileFlag(flags, cwd, 'note', false)),
      ...optional('reason', await readTextOrFileFlag(flags, cwd, 'reason', false)),
      ...(ask ? botItemAskParams(ask, comment) : optional('comment', comment)),
      ...files(flags, cwd)
    })
  },
  'bot item comment': async (ctx) => {
    const { flags, cwd } = ctx
    const attached = files(flags, cwd)
    await write(ctx, 'bots.items.comment', {
      item: itemId(flags),
      // Files alone make a comment.
      text: (await readTextOrFileFlag(flags, cwd, 'text', !attached.files)) ?? '',
      ...attached
    })
  },
  'bot item done': async (ctx) => {
    const { flags, cwd } = ctx
    await write(ctx, 'bots.items.done', {
      item: itemId(flags),
      ...optional('note', await readTextOrFileFlag(flags, cwd, 'note', false))
    })
  },
  'bot item cancel': async (ctx) => {
    const { flags, cwd } = ctx
    await write(ctx, 'bots.items.cancel', {
      item: itemId(flags),
      reason: await readTextOrFileFlag(flags, cwd, 'reason', true)
    })
  },
  'bot item link': async (ctx) => {
    await write(ctx, 'bots.items.link', {
      item: itemId(ctx.flags),
      refs: getRepeatedStringFlag(ctx.flags, 'ref')
    })
  },
  'bot item list': async ({ flags, client, json }) => {
    const selector = getOptionalStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const status = getOptionalStringFlag(flags, 'status')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const priority = itemPriorityFlag(flags)
    const request = {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(status ? { statuses: status.split(',').map(statusFlag) } : {}),
      ...priority,
      byPriority: true,
      ...(flags.has('all') ? { all: true } : {}),
      ...(flags.has('here') ? { here: true } : {}),
      ...optional('chat', getOptionalStringFlag(flags, 'chat')),
      ...optional('link', getOptionalStringFlag(flags, 'link')),
      ...(limit !== undefined ? { limit } : {}),
      ...optional('cursor', getOptionalStringFlag(flags, 'cursor'))
    }
    const result =
      priority.priority === undefined
        ? await callBots<BotItemListView>(client, 'bots.items.list', request)
        : await client.call<BotItemListView>('bots.items.list', request, {
            requestSelection: itemCapabilitySelection(request, [PRIORITY_REQUIREMENT])
          })
    print(result, json, (value) => formatBotItemList(value, Date.now()))
  },
  'bot item show': async ({ flags, client, json }) => {
    const result = await callBots<BotItemShowView>(client, 'bots.items.show', {
      ...callerChat(),
      item: itemId(flags),
      ...optional('after', getOptionalStringFlag(flags, 'after'))
    })
    print(result, json, formatBotItemShow)
  }
}
