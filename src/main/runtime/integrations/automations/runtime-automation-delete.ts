// Deleting an automation withdraws its prompts still waiting in their chats, so none runs once its
// chat goes idle. A prompt that already went keeps its turn and its result, and a card a person has
// edited since is theirs and stays.
import { groupedBy } from '#shared/collections/grouped-by'
import type { Automation } from '#shared/automations/automation-definition'
import type { ReadonlyAutomationRun } from '#shared/automations/history/automation-run'
import type { AutomationOwnerPrecondition } from '#shared/automations/ownership/automation-owner-precondition'
import { isRetryableStartFailure } from '#shared/automations/scheduling/automation-start-retry'
import { automationRunOperationId } from '../../../automations/launch/automation-run-operation'
import type {
  AutomationQueuedCard,
  AutomationQueuedPrompts
} from '../../../native-chat/agent-session-journal/chat-reads/journal-message-chats'
import type { AgentSessionJournal } from '../../../native-chat/agent-session-journal/store/journal-store'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type PromptRun = Pick<ReadonlyAutomationRun, 'id' | 'createdAt'>

export type PromptsWithdrawn = (sessionId: string, messageIds: readonly string[]) => Promise<void>

export type LaneJournal = Pick<AgentSessionJournal, 'queuedMessages'>

type AutomationRemoved = { removed: boolean; id: string }

/** The user's delete, or its bot's or connector's: its prompts still queued are withdrawn after it. */
export async function deleteRuntimeAutomation(
  store: RuntimeStore | null,
  automation: Automation,
  withdrawn: PromptsWithdrawn,
  expectedOwner?: AutomationOwnerPrecondition
): Promise<AutomationRemoved> {
  // Read first: the delete drops the automation's runs with it.
  const prompts = queuedPrompts(automation, store?.listAutomationRuns(automation.id) ?? [])
  const result = await removeRuntimeAutomation(store, automation, expectedOwner)
  if (prompts) {
    // Not awaited: a chat's lane can be busy for as long as its agent takes to start.
    withdrawQueuedPrompts(prompts, withdrawn)
  }
  return result
}

/** Only removes the automation: its prompts still queued in their chats go as before. */
export async function removeRuntimeAutomation(
  store: RuntimeStore | null,
  automation: Automation,
  expectedOwner?: AutomationOwnerPrecondition
): Promise<AutomationRemoved> {
  if (!store) {
    throw new Error('runtime_unavailable')
  }
  store.deleteAutomation(automation.id, expectedOwner ? { expectedOwner } : undefined)
  await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
  return { removed: true, id: automation.id }
}

/** What finds an automation's queued cards once its runs are gone; null when it can have none. */
function queuedPrompts(
  automation: Pick<Automation, 'id'> & { bot?: unknown },
  runs: readonly PromptRun[]
): AutomationQueuedPrompts | null {
  // Even a cancelled run can still have a waiting prompt. Bot cards name their automation.
  const reuseSendIds = automation.bot
    ? []
    : runs.map((run) => automationRunOperationId(run, 'reuse-send'))
  return automation.bot || reuseSendIds.length > 0
    ? { automationId: automation.id, reuseSendIds }
    : null
}

/** Whether one of these runs' prompts is still queued, so deleting the automation withdraws it. */
export async function deleteWithdrawsRunPrompt(
  openStore: () => Promise<Pick<AgentSessionRecordStore, 'cardsQueuedByAutomation'>>,
  automation: Parameters<typeof queuedPrompts>[0],
  runs: readonly PromptRun[]
): Promise<boolean> {
  const prompts = queuedPrompts(automation, runs)
  if (!prompts) {
    return false
  }
  const store = await openStore()
  const cards = await store.cardsQueuedByAutomation(prompts)
  return cards.some(({ runId }) => runId === undefined || runs.some((run) => run.id === runId))
}

/** A retry's prompt is in `sessionId` now, so the copies its failed starts left queued are withdrawn.
 *  Copies in that chat go while the retry's send still holds its lane (`journal`), so its queue can't
 *  send one first; other chats are not waited for, since their lanes can be busy. */
export async function withdrawFailedStartPrompts(
  retry: Pick<
    ReadonlyAutomationRun,
    'automationId' | 'trigger' | 'scheduledFor' | 'event' | 'rerun'
  >,
  runs: readonly ReadonlyAutomationRun[],
  withdrawn: PromptsWithdrawn,
  sessionId: string,
  journal?: LaneJournal
): Promise<void> {
  const failed = new Set(
    runs
      .filter(
        (run) =>
          isRetryableStartFailure(run) &&
          (retry.trigger === 'manual'
            ? !retry.rerun ||
              (run.scheduledFor === retry.scheduledFor && run.event?.key === retry.event?.key)
            : run.trigger === retry.trigger &&
              run.scheduledFor === retry.scheduledFor &&
              // Two events can share a time; a retry passes on its own event.
              run.event?.key === retry.event?.key)
      )
      .map((run) => run.id)
  )
  if (failed.size === 0) {
    return
  }
  const prompts = { automationId: retry.automationId, reuseSendIds: [] }
  withdrawQueuedPrompts(
    prompts,
    withdrawn,
    (card) => card.runId !== undefined && failed.has(card.runId)
  )
  if (!journal) {
    return
  }
  const { withdrawUnsettledInLane } =
    await import('../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-stop')
  const taken = await withdrawUnsettledInLane(journal, ({ body }) =>
    Boolean(body.automationRun && failed.has(body.automationRun.runId))
  )
  if (taken.length > 0) {
    // Not awaited: it may need this lane.
    void withdrawn(
      sessionId,
      taken.map((card) => card.messageId)
    ).catch((error: unknown) =>
      console.warn("[automations] could not settle a failed start's withdrawn prompt", {
        sessionId,
        error
      })
    )
  }
}

function withdrawQueuedPrompts(
  prompts: AutomationQueuedPrompts,
  withdrawn: PromptsWithdrawn,
  takes?: (card: AutomationQueuedCard) => boolean
): void {
  const host = getStructuredAgentSessionHost()
  if (host) {
    void withdrawFromHost(host, prompts, withdrawn, takes)
    return
  }
  // Nothing drains a chat before its host is installed, so the withdraw waits for it.
  const stop = onStructuredAgentSessionHostChanged(() => {
    const installed = getStructuredAgentSessionHost()
    if (installed) {
      stop()
      void withdrawFromHost(installed, prompts, withdrawn, takes)
    }
  })
}

async function withdrawFromHost(
  host: StructuredAgentSessionHost,
  prompts: AutomationQueuedPrompts,
  withdrawn: PromptsWithdrawn,
  takes: (card: AutomationQueuedCard) => boolean = () => true
): Promise<void> {
  try {
    const cards = groupedBy(
      (await host.deps.store.cardsQueuedByAutomation(prompts)).filter(takes),
      (card) => card.sessionId
    )
    if (cards.size === 0) {
      return
    }
    const { withdrawUnsettledQueuedMessages } =
      await import('../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-stop')
    const withdrawFrom = async (
      sessionId: string,
      queued: readonly AutomationQueuedCard[]
    ): Promise<void> => {
      // Queued right behind the open, so a delivery the open wakes can't send the card first.
      const [, taken] = await Promise.all([
        host.conversation(sessionId),
        withdrawUnsettledQueuedMessages(host, sessionId, {
          // A changed fingerprint is a person's edit saved since the read.
          matches: ({ messageId, fingerprint }) =>
            queued.some((card) => card.messageId === messageId && card.fingerprint === fingerprint)
        })
      ])
      if (taken.length > 0) {
        await withdrawn(
          sessionId,
          taken.map((card) => card.messageId)
        )
      }
    }
    await Promise.all(
      Array.from(cards, ([sessionId, queued]) =>
        withdrawFrom(sessionId, queued).catch((error: unknown) =>
          console.warn("[automations] could not withdraw an automation's queued prompt", {
            sessionId,
            error
          })
        )
      )
    )
  } catch (error) {
    console.warn("[automations] could not find an automation's queued prompts", error)
  }
}
