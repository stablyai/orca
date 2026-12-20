import {
  pluginMemoryTurnResultSchema,
  WORKER_METHODS,
  type PluginMemoryTurnResult
} from '../../../../shared/plugins/workers/plugin-host-protocol'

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
  timeoutMs: number
): Promise<PluginMemoryTurnResult> {
  const raw = await send(
    WORKER_METHODS.memoryTurn,
    { phase, botId, text },
    timeoutMs,
    WORKER_METHODS.memoryTurn
  )
  return pluginMemoryTurnResultSchema.parse(raw)
}
