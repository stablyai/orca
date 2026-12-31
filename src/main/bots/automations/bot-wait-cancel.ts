// A bot's wait deleted while it still waits was cancelled; the bot keeps that so the wait's chat card says so.
import { onceClaimed, waitRuns } from '#shared/automation-once'
import {
  itemWaitEndedByRun,
  itemWaitFacts,
  type ItemWaitEnded,
  type ItemWaitFacts
} from '#shared/automations/item-wait-events'
import type { AutomationOwnerPrecondition } from '#shared/automations/ownership/automation-owner-precondition'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { BotCancelledWait } from '#shared/bots/automations/bot-cancelled-waits'
import { deleteWithdrawsRunPrompt } from '../../runtime/integrations/automations/runtime-automation-delete'

type WaitCancelAutomations = {
  show: (
    id: string
  ) => Pick<Automation, 'id' | 'name' | 'on' | 'once'> & { bot?: { botId: string } | null }
  listRuns: (
    id: string
  ) => readonly Pick<
    AutomationRun,
    | 'id'
    | 'createdAt'
    | 'status'
    | 'trigger'
    | 'scheduledFor'
    | 'event'
    | 'chatSessionId'
    | 'launchedAt'
    | 'terminalSessionId'
    | 'terminalPaneKey'
  >[]
  delete: (
    id: string,
    expectedOwner?: AutomationOwnerPrecondition
  ) => Promise<{ removed: boolean; id: string }>
}

/** The runtime calls a cancel makes. */
export type WaitCancelRuntime = {
  parts: {
    commands: { automations: WaitCancelAutomations }
    bots: {
      records: {
        update: (botId: string, updates: { cancelledWait: BotCancelledWait }) => Promise<unknown>
      }
      botItems: { waitEnded: (ended: ItemWaitEnded) => Promise<void> }
      /** Serializes removals and identifies a run still waiting on its precheck. */
      inAutomationLane: <T>(
        automationId: string,
        operation: (precheckingRunId?: string) => Promise<T>
      ) => Promise<T>
    }
    host: { openAgentSessionRecordStore: Parameters<typeof deleteWithdrawsRunPrompt>[0] }
  }
}

type DeletedWait =
  | { kind: 'cancelled'; botId?: string; facts: ItemWaitFacts }
  | { kind: 'run'; ended: ItemWaitEnded }

/** Whether the delete withdraws the wait's own prompt before any agent took it. */
async function withdrawsClaimedPrompt(
  runtime: WaitCancelRuntime,
  automation: ReturnType<WaitCancelAutomations['show']>,
  runs: ReturnType<WaitCancelAutomations['listRuns']>
): Promise<boolean> {
  try {
    return await deleteWithdrawsRunPrompt(
      () => runtime.parts.host.openAgentSessionRecordStore(),
      automation,
      waitRuns(automation, runs).filter((run) => run.trigger !== 'manual')
    )
  } catch (error) {
    console.warn("[bots] could not read a deleted wait's queued prompt", error)
    return false
  }
}

/** How a wait being deleted ended: cancelled if no agent took its prompt yet, or by its claimed run. */
async function waitEndingOnDelete(
  runtime: WaitCancelRuntime,
  id: string,
  precheckingRunId?: string
): Promise<DeletedWait | null> {
  try {
    const automation = runtime.parts.commands.automations.show(id)
    if (!automation.once) {
      return null
    }
    // The precheck holds a dispatching row but its prompt has not reached an agent.
    const runs = runtime.parts.commands.automations
      .listRuns(id)
      .filter((run) => run.id !== precheckingRunId)
    if (
      !onceClaimed(automation, runs) ||
      (await withdrawsClaimedPrompt(runtime, automation, runs))
    ) {
      return {
        kind: 'cancelled',
        botId: automation.bot?.botId,
        facts: itemWaitFacts(automation)
      }
    }
    const ended = itemWaitEndedByRun(automation, runs)
    return ended ? { kind: 'run', ended } : null
  } catch {
    // Unknown or not readable: the delete itself reports why.
    return null
  }
}

/**
 * Deletes the automation; a wait still waiting, or whose prompt is still queued, is recorded as
 * cancelled, while one whose prompt went records that run's ending before deletion drops its runs.
 * Serialized per automation so every delete path writes `wait_ended` at most once.
 */
export async function deleteAutomationRecordingCancelledWait(
  runtime: WaitCancelRuntime,
  id: string,
  expectedOwner: AutomationOwnerPrecondition | undefined
): Promise<{ removed: boolean; id: string }> {
  const { wait, result } = await runtime.parts.bots.inAutomationLane(
    id,
    async (precheckingRunId) => ({
      wait: await waitEndingOnDelete(runtime, id, precheckingRunId),
      result: await runtime.parts.commands.automations.delete(id, expectedOwner)
    })
  )
  if (wait && result.removed) {
    if (wait.kind === 'cancelled') {
      const at = Date.now()
      if (wait.botId) {
        // The wait is gone either way; a bot deleted meanwhile has no card left to update.
        await runtime.parts.bots.records
          .update(wait.botId, { cancelledWait: { automationId: id, at } })
          .catch((error: unknown) =>
            console.warn('[bots] could not record a cancelled wait', error)
          )
      }
      await runtime.parts.bots.botItems.waitEnded({
        ...wait.facts,
        ending: { kind: 'cancelled', at }
      })
    } else {
      await runtime.parts.bots.botItems.waitEnded(wait.ended)
    }
  }
  return result
}
