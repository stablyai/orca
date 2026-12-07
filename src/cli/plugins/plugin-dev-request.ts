import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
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
  const input = parseDataFlag(ctx)
  const timeoutMs = getOptionalPositiveIntegerFlag(ctx.flags, 'timeout-ms')
  const panel = method === 'plugins.devRequest' ? { panel: stringFlag(ctx, 'panel') } : {}
  const result = await callPlugins<PluginDevRequestReply>(
    ctx,
    method,
    { ...target, name, input, ...panel, timeoutMs },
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
