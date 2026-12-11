import { createHash } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { BOT_ITEM_STATUSES } from '../../../../shared/bots/bot-items'
import type { PluginErrorCode } from '../../../../shared/plugins/frames/plugin-protocol'
import { PLUGIN_HOST_API } from '../../../../shared/plugins/workers/plugin-host-api'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import { PluginHostCallError, PluginRuntimeCallError } from './plugin-host-call-scope'
import { pluginHostEffect as effect, pluginHostRpc as rpc } from './plugin-host-runtime-call'

const api = PLUGIN_HOST_API

const BOT_ITEM_FAILURES: ReadonlyMap<string, [PluginErrorCode, string]> = new Map([
  ['not_found', ['action_failed', 'no matching bot item was found']],
  ['item_closed', ['conflict', 'this item is closed']],
  ['item_changed', ['conflict', 'this item is no longer waiting on that question']],
  ['request_mismatch', ['conflict', 'idempotency key was already used with a different answer']],
  ['not_owner', ['not_permitted', 'only the host owner can answer a bot item']],
  ['invalid_argument', ['invalid_params', 'invalid bot item answer parameters']],
  ['bots_disabled', ['unavailable', 'bots are disabled on this Orca host']]
])

function mapBotItemError(error: unknown): never {
  if (error instanceof PluginRuntimeCallError && error.cause instanceof Error) {
    const raw = error.cause
    // Preserve approval/cancellation refusals thrown by context.plugin.assertActive() inside the RPC handler.
    if (
      raw.cause instanceof PluginHostCallError ||
      (raw.cause instanceof Error && raw.cause.name === 'AbortError')
    ) {
      throw raw.cause
    }
    const code = 'code' in raw && typeof raw.code === 'string' ? raw.code : undefined
    const mapped = code ? BOT_ITEM_FAILURES.get(code) : undefined
    if (mapped) {
      throw new PluginRuntimeCallError(mapped[0], mapped[1], undefined, error.detail, {
        cause: raw
      })
    }
  }
  throw error
}

const botsListAnswer = lazyZodSchema(() =>
  z.object({
    bots: z.array(z.object({ id: z.string(), name: z.string() }))
  })
)

const ownerAnswerRpcResult = lazyZodSchema(() =>
  z.object({
    item: z.object({
      uid: z.string().min(1),
      number: z.number().int().positive(),
      status: z.enum(BOT_ITEM_STATUSES)
    }),
    eventId: z.string().min(1),
    replayed: z.boolean()
  })
)

/** Bounded, collision-resistant per-plugin idempotency namespace well within the 256-char RPC limit. */
function scopedPluginIdempotencyKey(pluginId: string, key: string): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([pluginId, key]))
    .digest('hex')
  return `plugin:v1:${digest}`
}

export const PLUGIN_BOT_ITEM_HANDLERS = {
  'bots.answerItem': bind(api['bots.answerItem'], async (params, ctx) => {
    const { bots } = botsListAnswer.parse(
      await rpc(ctx.services)(
        'bots.list',
        undefined,
        ctx.scope.signal ? { signal: ctx.scope.signal } : {}
      ).catch(mapBotItemError)
    )
    const selector = params.bot.trim()
    const key = selector.toLowerCase()
    const bot =
      bots.find((entry) => entry.id === selector) ??
      bots.find((entry) => entry.name.toLowerCase() === key)
    if (!bot) {
      throw new PluginHostCallError('action_failed', 'no bot matches this selector')
    }
    const raw = await effect(ctx, 'bots.items.owner.answer', {
      botId: bot.id,
      item: params.item,
      questionEventId: params.questionEventId,
      ...(params.replies ? { replies: params.replies } : {}),
      ...(params.text !== undefined ? { text: params.text } : {}),
      // Scoped to this plugin with bounded length so max-length plugin ids and keys stay within the RPC limit.
      ...(params.idempotencyKey
        ? { idempotencyKey: scopedPluginIdempotencyKey(ctx.pluginId, params.idempotencyKey) }
        : {})
    }).catch(mapBotItemError)
    const answer = ownerAnswerRpcResult.parse(raw)
    return {
      itemUid: answer.item.uid,
      itemNumber: answer.item.number,
      status: answer.item.status,
      eventId: answer.eventId,
      replayed: answer.replayed
    }
  })
} satisfies Record<string, BoundPluginHostMethod>
