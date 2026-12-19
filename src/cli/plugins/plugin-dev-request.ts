import { PANEL_MESSAGE_MAX_BYTES } from '../../shared/plugins/frames/plugin-frame-bridge'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalPositiveIntegerFlag } from '../arguments/flags'
import { printPluginResult, requirePluginPathArg } from './plugin-cli-output'
import { parseDataFlag } from './plugin-dev-emit'
import { callPlugins, devTargetParams, requirePluginKey, stringFlag } from './plugin-runtime'

export type PluginDevRequestReply = { pluginKey: string; name: string; result: unknown }

const DEFAULT_HANDLER_TIMEOUT_MS = 30_000
// Why: the host may start the worker first, so the CLI waits past the handler's own deadline.
const WORKER_START_GRACE_MS = 30_000

async function requestHandler(
  ctx: HandlerContext,
  method: 'plugins.request' | 'plugins.devRequest',
  target: Record<string, string>
): Promise<void> {
  const name = requirePluginPathArg(ctx, 'name')
  const raw = ctx.flags.get('data')
  // Why: a bare or blank --data would otherwise reach the handler as null, like an omitted flag.
  if (ctx.flags.has('data') && (typeof raw !== 'string' || raw.trim() === '')) {
    throw new RuntimeClientError('invalid_argument', '--data needs a JSON value, such as null.')
  }
  // Why before parsing: parsing and re-serializing can shrink or grow it, so count what the caller passed.
  if (
    method === 'plugins.request' &&
    typeof raw === 'string' &&
    Buffer.byteLength(raw, 'utf8') > PANEL_MESSAGE_MAX_BYTES
  ) {
    throw new RuntimeClientError('invalid_argument', 'Pass at most 64 KiB of JSON in --data.')
  }
  const input = parseDataFlag(ctx)
  const timeoutMs = getOptionalPositiveIntegerFlag(ctx.flags, 'timeout-ms')
  const payload =
    method === 'plugins.request'
      ? { inputJson: typeof raw === 'string' ? raw : undefined }
      : { input, panel: stringFlag(ctx, 'panel') }
  const result = await callPlugins<PluginDevRequestReply>(
    ctx,
    method,
    { ...target, name, ...payload, timeoutMs },
    { timeoutMs: (timeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS) + WORKER_START_GRACE_MS }
  )
  printPluginResult(ctx, result, JSON.stringify(result.result ?? null, null, 2))
}

export const PLUGIN_DEV_REQUEST_HANDLERS: Record<string, CommandHandler> = {
  'plugin request': (ctx) =>
    requestHandler(ctx, 'plugins.request', { pluginKey: requirePluginKey(ctx) }),
  'plugin dev request': (ctx) =>
    requestHandler(
      ctx,
      'plugins.devRequest',
      devTargetParams(ctx, requirePluginPathArg(ctx, 'target'))
    )
}
