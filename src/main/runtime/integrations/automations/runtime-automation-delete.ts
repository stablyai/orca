// Deleting an automation withdraws its prompts still waiting in their chats, so none runs once its
// chat goes idle. A chat the automation shares keeps its already-sent turn (only queued cards go). A
// new chat the run owns (--runs-in new or a non-bot chat launch) is stopped and closed unless a
// person took it over. A prompt that already went keeps its turn and its result, and a card a
// person has edited since is theirs and stays.
import { groupedBy } from '../../../../shared/collections/grouped-by'
import type { Automation } from '../../../../shared/automations/automation-definition'
import {
  isFinalAutomationRunStatus,
  type ReadonlyAutomationRun
} from '../../../../shared/automations/history/automation-run'
import type { AutomationOwnerPrecondition } from '../../../../shared/automations/ownership/automation-owner-precondition'
import { automationRunOperationId } from '../../../automations/launch/automation-run-operation'
import type {
  AutomationQueuedCard,
  AutomationQueuedPrompts
} from '../../../native-chat/agent-session-journal/chat-reads/journal-message-chats'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type PromptRun = Pick<ReadonlyAutomationRun, 'id' | 'status' | 'createdAt'>
type RunChatCandidate = Pick<
  ReadonlyAutomationRun,
  'id' | 'status' | 'createdAt' | 'sessionKind' | 'chatSessionId'
>

export type PromptsWithdrawn = (sessionId: string, messageIds: readonly string[]) => Promise<void>

export type {
  CloseDeletedAutomationRunChatsGuards,
  CloseOwnedRunChats,
  DeletedAutomationRunChat
} from './runtime-automation-delete-run-chats'
import type {
  CloseDeletedAutomationRunChatsGuards,
  CloseOwnedRunChats,
  DeletedAutomationRunChat
} from './runtime-automation-delete-run-chats'

type DeleteRuntimeAutomationOptions = {
  forgetRuns?: (automationId: string, runIds: readonly string[]) => void
  closeOwnedRunChats?: CloseOwnedRunChats
}

type AutomationRemoved = { removed: boolean; id: string }

/** The user's delete, or its bot's or connector's: its prompts still queued are withdrawn after it. */
export async function deleteRuntimeAutomation(
  store: RuntimeStore | null,
  automation: Automation,
  withdrawn: PromptsWithdrawn,
  expectedOwner?: AutomationOwnerPrecondition,
  options?: DeleteRuntimeAutomationOptions
): Promise<AutomationRemoved> {
  // Read first: the delete drops the automation's runs with it.
  const runs = store?.listAutomationRuns?.(automation.id) ?? []
  const prompts = queuedPrompts(automation, runs)
  const ownedChats = ownedRunChatsToClose(automation, runs)
  const result = await removeRuntimeAutomation(store, automation, expectedOwner)
  options?.forgetRuns?.(
    automation.id,
    ownedChats.map((chat) => chat.runId)
  )
  if (prompts) {
    // Not awaited: a chat's lane can be busy for as long as its agent takes to start.
    withdrawQueuedPrompts(prompts, withdrawn)
  }
  if (ownedChats.length > 0) {
    closeOwnedRunChatsWhenHostReady(ownedChats, options?.closeOwnedRunChats)
  }
  return result
}

/** Only removes the automation: its prompts still queued in their chats go as before. */
export async function removeRuntimeAutomation(
  store: RuntimeStore | null,
  automation: Automation,
  expectedOwner?: AutomationOwnerPrecondition
): Promise<AutomationRemoved> {
  if (!store?.deleteAutomation) {
    throw new Error('runtime_unavailable')
  }
  store.deleteAutomation(automation.id, expectedOwner ? { expectedOwner } : undefined)
  await store.flushPendingOrThrowAsync?.({ drainToStableGeneration: false })
  return { removed: true, id: automation.id }
}

/** What finds an automation's queued cards once its runs are gone; null when it can have none. */
function queuedPrompts(
  automation: Pick<Automation, 'id'> & { bot?: unknown },
  runs: readonly PromptRun[]
): AutomationQueuedPrompts | null {
  const reuseSendIds = runs.flatMap((run) =>
    isFinalAutomationRunStatus(run.status) ? [] : [automationRunOperationId(run, 'reuse-send')]
  )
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

/** The automation's own new-chat runs still live enough to hold a provider, restart offer or takeover. */
function ownedRunChatsToClose(
  automation: Pick<Automation, 'id' | 'bot' | 'surface' | 'reuseSession'>,
  runs: readonly RunChatCandidate[]
): DeletedAutomationRunChat[] {
  const ownsNewChats = automation.bot
    ? automation.bot.runsIn !== 'chat'
    : automation.surface === 'chat' && !automation.reuseSession
  if (!ownsNewChats) {
    return []
  }
  const chats = new Map<string, DeletedAutomationRunChat>()
  for (const run of runs) {
    if (
      run.sessionKind !== 'chat' ||
      typeof run.chatSessionId !== 'string' ||
      run.chatSessionId.length === 0 ||
      (isFinalAutomationRunStatus(run.status) && run.status !== 'dispatch_failed') ||
      chats.has(run.chatSessionId)
    ) {
      continue
    }
    chats.set(run.chatSessionId, {
      sessionId: run.chatSessionId,
      automationId: automation.id,
      runId: run.id,
      runMessageId: automationRunOperationId(run, automation.bot ? 'run-message' : 'fresh-launch'),
      runCreatedAt: run.createdAt,
      ...(automation.bot ? { botId: automation.bot.botId } : {})
    })
  }
  return [...chats.values()]
}

function closeOwnedRunChatsWhenHostReady(
  chats: readonly DeletedAutomationRunChat[],
  close: CloseOwnedRunChats | undefined
): void {
  const closeIn = (host: StructuredAgentSessionHost): void => {
    void Promise.resolve()
      .then(() => (close ? close(host, chats) : closeDeletedAutomationRunChats(host, chats)))
      .catch((error: unknown) =>
        console.warn("[automations] could not close a deleted automation's run chats", error)
      )
  }
  const host = getStructuredAgentSessionHost()
  if (host) {
    closeIn(host)
    return
  }
  const stop = onStructuredAgentSessionHostChanged(() => {
    const installed = getStructuredAgentSessionHost()
    if (installed) {
      stop()
      closeIn(installed)
    }
  })
}

export async function closeDeletedAutomationRunChats(
  host: StructuredAgentSessionHost,
  chats: readonly DeletedAutomationRunChat[],
  guards?: CloseDeletedAutomationRunChatsGuards
): Promise<void> {
  const { closeDeletedAutomationRunChats: close } =
    await import('./runtime-automation-delete-run-chats')
  await close(host, chats, guards)
}

function withdrawQueuedPrompts(
  prompts: AutomationQueuedPrompts,
  withdrawn: PromptsWithdrawn
): void {
  const host = getStructuredAgentSessionHost()
  if (host) {
    void withdrawFromHost(host, prompts, withdrawn)
    return
  }
  // Nothing drains a chat before its host is installed, so the withdraw waits for it.
  const stop = onStructuredAgentSessionHostChanged(() => {
    const installed = getStructuredAgentSessionHost()
    if (installed) {
      stop()
      void withdrawFromHost(installed, prompts, withdrawn)
    }
  })
}

async function withdrawFromHost(
  host: StructuredAgentSessionHost,
  prompts: AutomationQueuedPrompts,
  withdrawn: PromptsWithdrawn
): Promise<void> {
  try {
    const cards = groupedBy(
      await host.deps.store.cardsQueuedByAutomation(prompts),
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
          console.warn("[automations] could not withdraw a deleted automation's queued prompt", {
            sessionId,
            error
          })
        )
      )
    )
  } catch (error) {
    console.warn("[automations] could not find a deleted automation's queued prompts", error)
  }
}
