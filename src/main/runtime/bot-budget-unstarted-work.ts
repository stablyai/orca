import { BotBudgetCoverageEnds } from './bot-budget-coverage-ends'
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
  const recorded: string[] = []
  type UnstartedEnd = { botId: string; sourceId: string; now: number }
  const write = async ({ botId, now }: UnstartedEnd): Promise<void> => {
    const current = await runtime.openAgentSessionRecordStore()
    await current.botBudgets.markUnavailable({
      botId,
      sourceId,
      ...observation,
      now,
      active: false,
      neverStarted: true
    })
  }
  const failed = (error: unknown): void =>
    console.warn('[bots] unstarted work budget coverage could not be settled', error)
  // Without its own incarnation, a late end could close a newer attempt that did start.
  const ownAttempt = observation.incarnation !== undefined
  const ends = new BotBudgetCoverageEnds<UnstartedEnd>(write, failed)
  const cleanup = async (): Promise<void> => {
    if (!canProveNeverStarted) {
      return
    }
    const now = Date.now()
    const unstarted = recorded.map((botId) => ({ botId, sourceId, now }))
    if (ownAttempt) {
      await ends.record(unstarted)
      return
    }
    for (const end of unstarted) {
      await write(end).catch(failed)
    }
  }
  for (const botId of botIds) {
    try {
      if (
        await store.botBudgets.markUnavailable({ botId, sourceId, ...observation, active: true })
      ) {
        recorded.push(botId)
      }
    } catch (error) {
      if (ownAttempt) {
        // The write may have been saved before it failed.
        recorded.push(botId)
      }
      await cleanup()
      throw error
    }
  }
  return cleanup
}
