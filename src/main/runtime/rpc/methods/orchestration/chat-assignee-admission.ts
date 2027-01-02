import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as CODES } from '#shared/orchestration/orchestration-session-caller-codes'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import type { ChatHostRuntime } from '../../../session-tabs/chat/structured-chat-host-contract'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentTriggeredStartRefusal } from '../../../agent-session/records/agent-triggered-start-refusal'
import { isCloudChatAgent } from '#shared/agent-launch/cloud/cloud-chat-agent'
import { observeChatAssignee } from '../../../orchestration/workers/lifecycle/chat-assignee'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { OrchestrationPartyIdentity as OrchestrationParty } from '#shared/orchestration/mailbox/orchestration-party-identity'
import { readAgentSessionRecordStore } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { BOT_ITEM_ORIGIN_PREFIX } from '../bots/items/worker-origin'
import { replacementWorkerCommand } from './worker/start/replacement-worker-command'
import {
  refuseUndeliverableSessionRecipient,
  resolveTerminalAgentRecipient
} from './messaging/session-recipient'

const NO_EFFECTS = 'No effects were applied.'

/** A chat with no worker handle has no pane or process; its Dispatch names it by its Orca session ID alone. */
export const CHAT_WORKER_AUTHORITY = { paneKey: null, processIncarnation: null } as const

/** The chat a party is, whichever name reached it: a structured worker's handle names its chat too. Null for a terminal. */
export function chatAssigneeOf(party: OrchestrationParty): OrcaSessionId | null {
  return party.orcaSessionId
}

/** The `--terminal` a worker-start named, and the item it was for. */
type NamedWorkerTerminal = { terminal: string; origin?: string }

function closedWorkerChatMessage(
  db: OrchestrationDb,
  { terminal, origin }: NamedWorkerTerminal,
  record: AgentSessionConversationView | null | undefined
): string {
  const latest = isStructuredWorkerHandle(terminal)
    ? db.dispatchLookup.getLatestDispatchForTerminal(terminal)
    : undefined
  const worker = latest && db.workerDispatches.getWorkerDispatch(latest.id)
  const command = replacementWorkerCommand({
    item: origin?.slice(BOT_ITEM_ORIGIN_PREFIX.length),
    workspaceId: worker?.worktree_id ?? record?.location.workspaceId,
    agent: record?.provider
  })
  const sameItem =
    worker?.stage === 'settled'
      ? ` To continue that worker's own work, use \`orchestration send --to dispatch:${worker.dispatch_id} --subject "<follow-up>"\`.`
      : ''
  return `The chat --terminal ${terminal} names is closed, so it can't take this task. Start a new worker without --terminal: \`${command}\`.${sameItem} ${NO_EFFECTS}`
}

/** Use the same reach rules as mail before creating anything; return the assignee's currently running session. */
export async function admitChatAssignee(
  runtime: ChatHostRuntime,
  sessionId: OrcaSessionId,
  db: OrchestrationDb,
  named?: NamedWorkerTerminal
): Promise<AgentSessionConversationView> {
  // A failed install leaves no store, which the refusal below names.
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  const terminalRecipient = await resolveTerminalAgentRecipient(sessionId)
  // Read after every wait: the store this admission checks is the one it then observes.
  const store = readAgentSessionRecordStore()
  const refusal = refuseUndeliverableSessionRecipient(
    { sessionId, address: formatOrcaSessionAddress(sessionId) },
    store,
    db,
    terminalRecipient,
    NO_EFFECTS
  )
  if (refusal) {
    const message =
      named && refusal.unreachable === 'ended'
        ? closedWorkerChatMessage(db, named, store?.getRecord(sessionId))
        : refusal.message
    throw new OrchestrationError(refusal.code, message, { effectsApplied: false })
  }
  const observed = observeChatAssignee(sessionId, db, store)
  if (observed.status !== 'live') {
    throw new OrchestrationError(
      CODES.notLive,
      `Agent session ${sessionId} cannot take a task here: ${observed.reason} ${NO_EFFECTS}`,
      { effectsApplied: false }
    )
  }
  if (isCloudChatAgent(observed.session.provider)) {
    // It has no Orca commands to report with, and only `--cloud` starts pass the person's switch.
    throw new OrchestrationError(
      'cloud_chat_not_a_worker',
      `${formatOrcaSessionAddress(sessionId)} runs in the cloud, so it can't take a task from Orca. Start a cloud worker with worker-start --cloud "<why>" instead. ${NO_EFFECTS}`,
      { effectsApplied: false }
    )
  }
  return observed.session
}

/** Before a Dispatch is recorded, so the Task stays ready to be dispatched again. */
export async function refuseChatInStoppedDistro(sessionId: string): Promise<void> {
  const host = getStructuredAgentSessionHost()
  const refusal = host && (await agentTriggeredStartRefusal(host, sessionId))
  if (refusal) {
    throw new OrchestrationError(CODES.notLive, `${refusal} ${NO_EFFECTS}`, {
      effectsApplied: false
    })
  }
}

/** A coordinator can't be its own worker: it would answer its own task forever. */
export function refuseChatSelfAssignment(args: {
  sessionId: OrcaSessionId
  coordinatorSessionId: OrcaSessionId | null | undefined
  remedy: string
}): void {
  if (args.sessionId === args.coordinatorSessionId) {
    throw new OrchestrationError(
      'terminal_is_coordinator',
      `${formatOrcaSessionAddress(args.sessionId)} is this coordinator's own Orca session ID. ${args.remedy}`
    )
  }
}

/** A chat adopted as a worker is given the task, not launched; the decided mode stands. */
export function chatWorkerMode(
  mode: WorkerStartModeReceipt,
  chat: OrcaSessionId | null
): WorkerStartModeReceipt {
  return chat
    ? {
        ...mode,
        detail: `--terminal names the chat ${formatOrcaSessionAddress(chat)}; its task goes to that chat and no agent is launched.`
      }
    : mode
}
