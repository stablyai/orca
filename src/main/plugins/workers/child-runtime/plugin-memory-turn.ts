import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { pluginMemoryTurnSchema } from '../../../../shared/plugins/workers/plugin-host-protocol'
import type { BotMemoryProvider } from '../../../../shared/plugins/workers/plugin-worker-orca-api'

export async function runMemoryTurn(
  provider: BotMemoryProvider | undefined,
  params: unknown,
  signal: AbortSignal
): Promise<string | null> {
  const { phase, ...input } = pluginMemoryTurnSchema.parse(params)
  if (phase === 'afterTurn') {
    await provider?.afterTurn?.(input, signal)
    return null
  }
  const note = await provider?.beforeTurn(input, signal)
  return typeof note === 'string' ? sliceAtCodeUnitLimit(note, 4000) : null
}
