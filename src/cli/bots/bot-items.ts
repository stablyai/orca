// `orca bot item …`: a bot's items over `bots.items.*`. Writes run from the bot's own chat, which the
// host checks.
import { access } from 'node:fs/promises'
import { z } from 'zod'
import type { BotItemStatus } from '../../shared/bots/items/bot-items'
import { terminalWorkerTargetOfRef } from '#shared/bots/items/bot-item-terminal-ref'
import {
  BOTS_ITEM_ADD_OPTIONS_RUNTIME_CAPABILITY,
  BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY
} from '#shared/bots/items/bot-item-version-capability'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentNonBlankRepeatedStringFlag,
  getPresentStringFlag,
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
import { tryReadMetadata } from '../runtime/profile/metadata'
import { callerChat } from '../automations/automation-caller-chat'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callBots, findBot } from './bot-client'
import { botItemAskAdviceWithout } from '../../shared/bots/items/bot-item-ask-advice'
import { botItemAskFromFlags, botItemAskParams } from './bot-item-ask-flags'
import { BOT_ITEM_ASK_BOOLEAN_FLAGS } from '../specs/bot-items'
import { formatBotItemList, formatBotItemShow, formatBotItemWrite } from './bot-items-format'
import { resolveCallerFilePath } from '../arguments/caller-file-path'

type Flags = HandlerContext['flags']
const ItemHostStatus = z.object({ capabilities: z.array(z.string()).optional() })

function statusFlag(value: string): BotItemStatus {
  const known = botItemStatusFromCli(value)
  if (!known) {
    throw new RuntimeClientError('invalid_argument', `--status takes ${botItemStatusFlagWords()}`)
  }
  return known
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

type BotItemWrite =
  `bots.items.${'add' | 'cancel' | 'comment' | 'done' | 'link' | 'reassign' | 'set'}`

async function write(
  { client, json, flags }: HandlerContext,
  method: BotItemWrite,
  params: Record<string, unknown> & { expectedVersion?: number; check?: never }
): Promise<void> {
  const request = { ...callerChat(), ...params }
  const addOptions =
    method === 'bots.items.add' &&
    (params.idempotencyKey !== undefined ||
      params.status === 'needs_you' ||
      params.ask !== undefined ||
      params.comment !== undefined)
  const result =
    !addOptions && params.expectedVersion === undefined
      ? await callBots<BotItemWrite, Record<string, unknown>>(client, method, request)
      : await client.call<RpcResultByMethod[BotItemWrite]>(method, request, {
          requestSelection: {
            paramsForStatus: (raw) => {
              const status = ItemHostStatus.safeParse(raw)
              if (!status.success) {
                throw new RuntimeClientError(
                  'invalid_runtime_response',
                  'The Orca host returned an invalid status response.'
                )
              }
              const required = addOptions
                ? BOTS_ITEM_ADD_OPTIONS_RUNTIME_CAPABILITY
                : BOTS_ITEM_SET_VERSION_RUNTIME_CAPABILITY
              if (!status.data.capabilities?.includes(required)) {
                throw new RuntimeClientError(
                  'incompatible_runtime',
                  addOptions
                    ? 'Update Orca on this host before using a creation key or an initial item question.'
                    : 'This Orca host cannot check an item version before writing. Update Orca on that host.'
                )
              }
              return request
            }
          }
        })
  // Null answers only a link's dry run (`check`), which the params rule out.
  const { advice, ...view } = result.result!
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
  const paths = getPresentNonBlankRepeatedStringFlag(flags, 'file').map((path) =>
    resolveCallerFilePath(path, cwd)
  )
  return paths.length > 0 ? { files: paths } : {}
}

/** A link's full path from the caller's folder; undefined when it names no file. */
function linkFilePath(ref: string, cwd: string): string | undefined {
  const typed = ref.trim()
  return /^(?:dispatch|automation|item|pr|https?):/i.test(typed)
    ? undefined
    : resolveCallerFilePath(typed.replace(/^file:/, ''), cwd)
}

/** A file goes with its full path: the host would read a relative one from the folder of the item's bot,
 *  not from the caller's. `file:` keeps one whose name looks like a terminal handle from being refused. */
async function linkRefArg(ref: string, cwd: string, keyed = false): Promise<string> {
  const path = linkFilePath(ref, cwd)
  if (path === undefined) {
    return ref
  }
  // File existence can change between retries. Only an explicit path disambiguates a handle.
  if (keyed) {
    return terminalWorkerTargetOfRef(ref) === null ? `file:${path}` : ref
  }
  try {
    await access(path)
    return `file:${path}`
  } catch {
    return ref
  }
}

export const BOT_ITEM_HANDLERS: Record<string, CommandHandler> = {
  'bot item add': async (ctx) => {
    const { flags, cwd } = ctx
    const status = getOptionalStringFlag(flags, 'status')
    const idempotencyKey = getPresentStringFlag(flags, 'idempotency-key')
    const links = await Promise.all(
      getPresentNonBlankRepeatedStringFlag(flags, 'link').map((ref) =>
        linkRefArg(ref, cwd, idempotencyKey !== undefined)
      )
    )
    const ask = botItemAskFromFlags(ctx, BOT_ITEM_ASK_BOOLEAN_FLAGS)
    const comment = await readTextOrFileFlag(flags, cwd, 'comment', false)
    await write(ctx, 'bots.items.add', {
      ...optional('idempotencyKey', idempotencyKey),
      ...(ask ? botItemAskParams(ask, comment) : optional('comment', comment)),
      title: getRequiredStringFlag(flags, 'title'),
      ...optional('description', await readTextOrFileFlag(flags, cwd, 'description', false)),
      ...optional('doneMeans', await readTextOrFileFlag(flags, cwd, 'done-means', false)),
      ...(status ? { status: statusFlag(status) } : {}),
      ...(links.length > 0 ? { links } : {}),
      ...optional('forBot', getPresentStringFlag(flags, 'for')),
      ...optional('chat', getPresentStringFlag(flags, 'chat'))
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
      ...optional('note', await readTextOrFileFlag(flags, cwd, 'note', false)),
      ...optional('reason', await readTextOrFileFlag(flags, cwd, 'reason', false)),
      ...(flags.has('force') ? { force: true } : {}),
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
      ...optional('note', await readTextOrFileFlag(flags, cwd, 'note', false)),
      ...(flags.has('force') ? { force: true } : {}),
      ...optional('reason', await readTextOrFileFlag(flags, cwd, 'reason', false))
    })
  },
  'bot item cancel': async (ctx) => {
    const { flags, cwd } = ctx
    await write(ctx, 'bots.items.cancel', {
      item: itemId(flags),
      reason: await readTextOrFileFlag(flags, cwd, 'reason', true),
      ...(flags.has('force') ? { force: true } : {})
    })
  },
  'bot item link': async (ctx) => {
    await write(ctx, 'bots.items.link', {
      item: itemId(ctx.flags),
      refs: await Promise.all(
        getPresentNonBlankRepeatedStringFlag(ctx.flags, 'ref').map((ref) =>
          linkRefArg(ref, ctx.cwd)
        )
      )
    })
  },
  'bot item reassign': async (ctx) => {
    const { flags, cwd } = ctx
    const expectedVersion = getOptionalPositiveIntegerFlag(flags, 'expected-version')
    if (flags.has('expected-version') && expectedVersion === undefined) {
      const msg = '--expected-version needs a positive integer.'
      throw new RuntimeClientError('invalid_argument', msg)
    }
    await write(ctx, 'bots.items.reassign', {
      item: itemId(flags),
      to: getRequiredStringFlag(flags, 'to'),
      ...optional('chat', getPresentStringFlag(flags, 'chat')),
      ...optional('note', await readTextOrFileFlag(flags, cwd, 'note', false)),
      ...(expectedVersion === undefined ? {} : { expectedVersion })
    })
  },
  'bot item list': async ({ flags, client, cwd, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
    const botId = selector ? (await findBot(client, selector)).id : undefined
    const status = getOptionalStringFlag(flags, 'status')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const link = getOptionalStringFlag(flags, 'link')
    const result = await callBots(client, 'bots.items.list', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      ...(status ? { statuses: status.split(',').map(statusFlag) } : {}),
      ...(flags.has('all') ? { all: true } : {}),
      ...(flags.has('here') ? { here: true } : {}),
      ...(flags.has('everyone') ? { everyone: true } : {}),
      ...optional('chat', getOptionalStringFlag(flags, 'chat')),
      ...optional('link', link),
      ...optional('linkPath', link && linkFilePath(link, cwd)),
      ...(limit !== undefined ? { limit } : {}),
      ...optional('cursor', getOptionalStringFlag(flags, 'cursor'))
    })
    print(result, json, (value) => formatBotItemList(value, Date.now()))
  },
  'bot item show': async ({ flags, client, json }) => {
    const result = await callBots(client, 'bots.items.show', {
      ...callerChat(),
      item: itemId(flags),
      ...optional('after', getOptionalStringFlag(flags, 'after'))
    })
    // `item:<n>` opens on the chat's own computer, where another computer's number is another item.
    const localId = tryReadMetadata(client.userDataPath)?.runtimeId
    const isHere = !client.isRemote || (!!localId && localId === result._meta?.runtimeId)
    print(result, json, (view) => formatBotItemShow(view, Date.now(), isHere))
  }
}
