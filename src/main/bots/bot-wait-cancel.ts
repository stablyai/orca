// A bot's wait deleted while it still waits was cancelled; the bot keeps that so the wait's chat card says so.
import { onceClaimed } from '../../shared/automation-once'
import {
  itemWaitEndedByRun,
  itemWaitFacts,
  type ItemWaitEnded,
  type ItemWaitFacts
} from '../../shared/automations/item-wait-events'
import type {
  AutomationDefinitionVersion,
  AutomationOwnerPrecondition
} from '../../shared/automations/ownership/automation-owner-precondition'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { BotCancelledWait } from '../../shared/bots/bot-cancelled-waits'

/** The runtime calls a cancel makes. */
export type WaitCancelRuntime = {
  showAutomation: (
    id: string
  ) => Pick<Automation, 'id' | 'name' | 'on' | 'once'> & { bot?: { botId: string } | null }
  listAutomationRuns: (
    id: string
  ) => readonly Pick<
    AutomationRun,
    | 'id'
    | 'status'
    | 'trigger'
    | 'scheduledFor'
    | 'event'
    | 'chatSessionId'
    | 'launchedAt'
    | 'terminalSessionId'
    | 'terminalPaneKey'
  >[]
  deleteAutomation: (
    id: string,
    expectedOwner?: AutomationOwnerPrecondition,
    expectedDefinition?: AutomationDefinitionVersion
  ) => Promise<{ removed: boolean; id: string }>
  bots: {
    update: (botId: string, updates: { cancelledWait: BotCancelledWait }) => Promise<unknown>
  }
  botItems: { waitEnded: (ended: ItemWaitEnded) => Promise<void> }
  /** The scheduler's lane for this automation, where a wait's run is admitted. */
  inAutomationLane: <T>(automationId: string, operation: () => Promise<T>) => Promise<T>
}

type DeletedWait =
  | { kind: 'cancelled'; botId?: string; facts: ItemWaitFacts }
  | { kind: 'run'; ended: ItemWaitEnded }

/** How a wait being deleted ended: cancelled if still waiting, or by its claimed run if one started. */
function waitEndingOnDelete(runtime: WaitCancelRuntime, id: string): DeletedWait | null {
  try {
    const automation = runtime.showAutomation(id)
    if (!automation.once) {
      return null
    }
    const runs = runtime.listAutomationRuns(id)
    if (!onceClaimed(runs)) {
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
 * Deletes the automation; a wait still waiting is recorded as cancelled, while one whose run was
 * already claimed records that run's ending before deletion drops its runs. Done in the wait's
 * scheduler lane so every delete path writes `wait_ended` at most once.
 */
export async function deleteAutomationRecordingCancelledWait(
  runtime: WaitCancelRuntime,
  id: string,
  expectedOwner: AutomationOwnerPrecondition | undefined,
  expectedDefinition?: AutomationDefinitionVersion
): Promise<{ removed: boolean; id: string }> {
  const { wait, result } = await runtime.inAutomationLane(id, async () => ({
    wait: waitEndingOnDelete(runtime, id),
    result: expectedDefinition
      ? await runtime.deleteAutomation(id, expectedOwner, expectedDefinition)
      : await runtime.deleteAutomation(id, expectedOwner)
  }))
  if (wait && result.removed) {
    if (wait.kind === 'cancelled') {
      const at = Date.now()
      if (wait.botId) {
        // The wait is gone either way; a bot deleted meanwhile has no card left to update.
        await runtime.bots
          .update(wait.botId, { cancelledWait: { automationId: id, at } })
          .catch((error: unknown) =>
            console.warn('[bots] could not record a cancelled wait', error)
          )
      }
      await runtime.botItems.waitEnded({ ...wait.facts, ending: { kind: 'cancelled', at } })
    } else {
      await runtime.botItems.waitEnded(wait.ended)
    }
  }
  return result
}
