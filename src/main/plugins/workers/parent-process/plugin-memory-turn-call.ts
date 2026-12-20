import {
  pluginMemoryTurnResultSchema,
  WORKER_METHODS,
  type PluginMemoryTurnResult
} from '../../../../shared/plugins/workers/plugin-host-protocol'
import type { BotMemoryChatScope } from '../../../../shared/plugins/workers/plugin-worker-orca-api'

type SendWorkerRequest = (
  method: string,
  params: unknown,
  timeoutMs: number,
  label: string
) => Promise<unknown>

export async function requestPluginMemoryTurn(
  send: SendWorkerRequest,
  phase: 'beforeTurn' | 'afterTurn',
  botId: string,
  text: string,
  timeoutMs: number,
  chatScope?: BotMemoryChatScope
): Promise<PluginMemoryTurnResult> {
  const raw = await send(
    WORKER_METHODS.memoryTurn,
    { phase, botId, text, ...chatScope },
    timeoutMs,
    WORKER_METHODS.memoryTurn
  )
  return pluginMemoryTurnResultSchema.parse(raw)
}
