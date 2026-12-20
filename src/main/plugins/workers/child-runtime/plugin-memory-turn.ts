import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import {
  pluginMemoryTurnSchema,
  type PluginMemoryTurnResult
} from '../../../../shared/plugins/workers/plugin-host-protocol'
import type { BotMemoryProvider } from '../../../../shared/plugins/workers/plugin-worker-orca-api'

export async function runMemoryTurn(
  provider: BotMemoryProvider | undefined,
  params: unknown,
  signal: AbortSignal
): Promise<PluginMemoryTurnResult> {
  const { phase, ...input } = pluginMemoryTurnSchema.parse(params)
  if (!provider) {
    return { status: 'unhandled' }
  }
  if (phase === 'afterTurn') {
    await provider.afterTurn?.(input, signal)
    return { status: 'handled', note: null }
  }
  const note = await provider.beforeTurn(input, signal)
  return {
    status: 'handled',
    note: typeof note === 'string' ? sliceAtCodeUnitLimit(note, 4000) : null
  }
}
