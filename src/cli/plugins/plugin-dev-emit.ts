import type { PluginJsonValue } from '#shared/plugins/workers/plugin-host-api-storage-schemas'
import type { PluginDevEmitResult } from '#shared/plugins/events/plugin-dev-replies'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printPluginResult, requirePluginPathArg } from './plugin-cli-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callPlugins, devTargetParams, stringFlag } from './plugin-runtime'
import { errorMessage } from '../../shared/errors/error-message'

/** `--data` as JSON; shared by `dev emit` and `dev request`. */
export function parseDataFlag(ctx: HandlerContext): PluginJsonValue | undefined {
  const raw = stringFlag(ctx, 'data')
  if (raw === undefined) {
    return undefined
  }
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new RuntimeClientError('invalid_argument', `--data is not JSON: ${errorMessage(error)}`)
  }
}

function formatDelivered({ event, pluginKey, delivered }: PluginDevEmitResult): string {
  const frames = `${delivered.panels} open frame${delivered.panels === 1 ? '' : 's'}`
  if (!delivered.worker) {
    return `Sent ${event} to ${frames} of ${pluginKey}, not to a worker.`
  }
  const worker = `Sent ${event} to ${pluginKey}'s worker; handler errors show in \`orca plugin logs ${pluginKey}\`.`
  return delivered.panels > 0 ? `${worker}\nAlso sent to ${frames}.` : worker
}

export const PLUGIN_DEV_EMIT_HANDLERS: Record<string, CommandHandler> = {
  'plugin dev hook': async (ctx) => {
    const target = devTargetParams(ctx, requirePluginPathArg(ctx, 'target'))
    const event = requirePluginPathArg(ctx, 'event')
    const result = await callPlugins(ctx, 'plugins.devHook', {
      ...target,
      event,
      payload: parseDataFlag(ctx)
    })
    const decision = result.decision
    printPluginResult(
      ctx,
      result,
      decision.kind === 'deny'
        ? `${result.event}: denied by ${result.pluginKey}: ${decision.reason}`
        : `${result.event}: continue with ${JSON.stringify(decision.event)}`
    )
  },
  'plugin dev emit': async (ctx) => {
    const target = devTargetParams(ctx, requirePluginPathArg(ctx, 'target'))
    const event = requirePluginPathArg(ctx, 'event')
    const result = await callPlugins(ctx, 'plugins.devEmit', {
      ...target,
      event,
      payload: parseDataFlag(ctx)
    })
    printPluginResult(ctx, result, formatDelivered(result))
  }
}
