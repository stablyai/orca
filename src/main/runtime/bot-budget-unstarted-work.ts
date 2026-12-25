import type { OrcaRuntimeService } from './orca-runtime'

export async function recordBotBudgetUnstartedWork(
  runtime: OrcaRuntimeService,
  botIds: readonly string[],
  sourceId: string,
  observation: { now: number; incarnation?: string },
  canProveNeverStarted = true
): Promise<() => Promise<void>> {
  if (!botIds.length) {
    return async () => {}
  }
  const store = await runtime.openAgentSessionRecordStore()
  const inserted: string[] = []
  const cleanup = async (): Promise<void> => {
    if (!canProveNeverStarted) {
      return
    }
    for (const botId of inserted) {
      await store.botBudgets.markUnavailable({
        botId,
        sourceId,
        ...observation,
        now: Date.now(),
        active: false,
        neverStarted: true
      })
    }
  }
  try {
    for (const botId of botIds) {
      if (
        await store.botBudgets.markUnavailable({ botId, sourceId, ...observation, active: true })
      ) {
        inserted.push(botId)
      }
    }
  } catch (error) {
    await cleanup()
    throw error
  }
  return cleanup
}
