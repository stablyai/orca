import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { loadedBotGroups } from '../../../../bots/groups/bot-group-runtime-registry'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type {
  AgentJournalAgentHandoffItem,
  AgentJournalAgentStartItem
} from '#shared/agent-session/journal/agent-journal-creation-facts'
import type { AgentMessageSender } from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { WORKER_AGENT_STARTING_STAGE } from '../../db/worker-dispatch/worker-awaiting-agent-stage'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../addressing/orchestration-caller-identity'
import { botWorkHostOf } from '../../../../bots/work/bot-work-runtime'
import { prepareBotWorkerStart } from '../../../../bots/work/bot-work-start'

export type AgentCreationCard = AgentJournalAgentStartItem | AgentJournalAgentHandoffItem

/** Capture the caller's chat before its agent starts another; null when there is none.
 *  No publication work participates in launch settlement, including lookup and logging failures. */
export function prepareAgentCreationCard(
  callerSessionId: string | undefined
): ((card: () => AgentCreationCard) => void) | null {
  try {
    const host = getStructuredAgentSessionHost()
    const destination = callerSessionId && host?.captureAgentStartDestination(callerSessionId)
    if (!host || !destination) {
      return null
    }
    const captured = Promise.resolve(destination).catch((error: unknown) => {
      logStartCardFailure(error)
      return null
    })
    return (card) => {
      const observedAt = Date.now()
      void captured
        .then(async (destination) => {
          if (destination) {
            await host.appendAgentStart(destination, card(), observedAt)
          }
        })
        .catch(logStartCardFailure)
    }
  } catch (error) {
    logStartCardFailure(error)
    return null
  }
}

/** The started agent's sender, keeping the kind the launch knows when the lookup can't find it. */
export function startedAgentSender(
  runtime: OrcaRuntimeService,
  address: string,
  agent: AgentType | null,
  dispatchId?: string
): AgentMessageSender {
  const sender = runtime.parts.mail.orchestrationSenderNames.sender(address, dispatchId)
  return sender.agent || !agent ? sender : { ...sender, agent }
}

type WorkerStarted = {
  /** False for a start whose outcome is unknown: it may yet turn out ready, so a bot still records
   *  it, but the chat shows no card for it. */
  ready: boolean
  reusedTerminal?: boolean
  dispatchId: string
  taskId: string
  workerAddress: string
  task: string
  /** What this start launched; the only kind known for a worker on another host. */
  agent?: AgentType | null
  followUp?: AgentJournalAgentStartItem['followUp']
}

/** A remote worker's start, addressed by its Dispatch: the only address this host knows. */
export function dispatchWorkerStarted(
  ready: boolean,
  dispatchId: string,
  task: { id: string; spec: string },
  agent: AgentType | null
): WorkerStarted {
  const workerAddress = `dispatch:${dispatchId}`
  return { ready, dispatchId, taskId: task.id, workerAddress, task: task.spec, agent }
}

/** A started worker's card in its caller's chat, and a bot caller's work record. */
export async function prepareWorkerStartCard(
  runtime: OrcaRuntimeService,
  caller: OrchestrationEntryCaller | undefined
): Promise<(args: WorkerStarted) => void> {
  // A paired Orca has no chat here to show the card in, and is no bot here.
  const callerSession = sessionCallerOf(caller)
  const sessionId = callerSession?.sessionId
  const member = isBotGroupMemberSession(sessionId)
  const groups = member ? loadedBotGroups(runtime, sessionId) : null
  if (member && !groups) {
    throw new OrchestrationError(
      'runtime_unavailable',
      'Could not verify the group room. Retry the worker start when the room is available.',
      { effectsApplied: false, retryable: true }
    )
  }
  const publish = prepareAgentCreationCard(sessionId)
  const botWork = prepareBotWorkerStart(
    {
      bots: runtime.parts.bots.records,
      botWork: runtime.parts.bots.botWork,
      hostOf: (dispatchId) =>
        botWorkHostOf(runtime.parts.orchestration.getOrchestrationDb(), dispatchId)
    },
    callerSession
  )
  let operationId: string | null = null
  if (groups && sessionId) {
    try {
      operationId = await groups.captureLiveOperation(sessionId)
    } catch (error) {
      console.warn('[bot-groups] could not identify the turn starting a worker', error)
      throw new OrchestrationError(
        'runtime_unavailable',
        'Could not verify the current group turn. Retry the worker start.',
        { effectsApplied: false, retryable: true }
      )
    }
  }
  return (args) => {
    if (args.ready && !args.reusedTerminal && publish) {
      publish(() => ({
        kind: 'agent-start',
        dispatchId: args.dispatchId,
        worker: startedAgentSender(
          runtime,
          args.workerAddress,
          args.agent ?? null,
          args.dispatchId
        ),
        task: args.task,
        ...(args.followUp ? { followUp: args.followUp } : {})
      }))
    }
    if (groups) {
      void groups.recordWorker(operationId, args.dispatchId).catch(logStartCardFailure)
    }
    const followUpDispatchIds =
      (args.followUp || args.reusedTerminal) && runtime.parts.bots.records.list().length > 0
        ? followUpLineageIds(
            () => runtime.parts.orchestration.getOrchestrationDb(),
            args.dispatchId,
            args.followUp?.of
          )
        : undefined
    if (!args.reusedTerminal || followUpDispatchIds) {
      void botWork({
        taskId: args.taskId,
        dispatchId: args.dispatchId,
        reusedTerminal: args.reusedTerminal,
        followUpDispatchIds
      })
    }
  }
}

const FOLLOW_UP_ANCESTORS_SQL = `WITH RECURSIVE chain(id) AS (
  SELECT value FROM json_each(?)
  UNION
  SELECT d.follow_up_of_dispatch_id
    FROM dispatch_contexts d
    JOIN chain c ON d.id = c.id
   WHERE d.follow_up_of_dispatch_id IS NOT NULL
)
SELECT id FROM chain`

const LINEAGE_RESOURCE_IDS_SQL = `SELECT id
  FROM worker_terminal_resources
 WHERE owner_dispatch_id IN (SELECT value FROM json_each(?))
UNION
SELECT resource_id AS id
  FROM worker_terminal_resource_prior_owners
 WHERE dispatch_id IN (SELECT value FROM json_each(?))`

const RESOURCE_DISPATCH_IDS_SQL = `SELECT origin_dispatch_id AS id
  FROM worker_terminal_resources
 WHERE id IN (SELECT value FROM json_each(?))
UNION
SELECT owner_dispatch_id AS id
  FROM worker_terminal_resources
 WHERE id IN (SELECT value FROM json_each(?))
UNION
SELECT dispatch_id AS id
  FROM worker_terminal_resource_prior_owners
 WHERE resource_id IN (SELECT value FROM json_each(?))`

/** Dispatch ids in a continued worker's lineage, covering follow-ups and terminal reuse. */
export function followUpLineageIds(
  getDb: () => OrchestrationDb,
  dispatchId: string,
  followUpOf?: string
): string[] {
  const seenDispatches = new Set<string>()
  const seenResources = new Set<string>()
  const collectUnseen = (rows: readonly { id?: unknown }[], seen: Set<string>): string[] => {
    const fresh: string[] = []
    for (const row of rows) {
      if (typeof row.id === 'string' && row.id && !seen.has(row.id)) {
        seen.add(row.id)
        fresh.push(row.id)
      }
    }
    return fresh
  }
  let frontier = [...new Set(followUpOf ? [dispatchId, followUpOf] : [dispatchId])]
  try {
    const db = getDb().db
    while (frontier.length > 0) {
      const newlyDiscovered = collectUnseen(
        db.prepare(FOLLOW_UP_ANCESTORS_SQL).all(JSON.stringify(frontier)),
        seenDispatches
      )
      if (newlyDiscovered.length === 0) {
        break
      }
      const dispatchJson = JSON.stringify(newlyDiscovered)
      const newResources = collectUnseen(
        db.prepare(LINEAGE_RESOURCE_IDS_SQL).all(dispatchJson, dispatchJson),
        seenResources
      )
      if (newResources.length === 0) {
        break
      }
      const resourceJson = JSON.stringify(newResources)
      const resourceDispatches = db
        .prepare(RESOURCE_DISPATCH_IDS_SQL)
        .all(resourceJson, resourceJson, resourceJson)
      frontier = []
      for (const row of resourceDispatches) {
        if (typeof row.id === 'string' && row.id && !seenDispatches.has(row.id)) {
          frontier.push(row.id)
        }
      }
    }
  } catch (error) {
    logStartCardFailure(error)
    for (const id of frontier) {
      seenDispatches.add(id)
    }
  }
  return [...seenDispatches]
}

function logStartCardFailure(error: unknown): void {
  try {
    console.warn('[orchestration] recording a started agent in its caller chat failed', error)
  } catch {
    // Display bookkeeping cannot change a successful launch.
  }
}

/** An unknown outcome with an agent launched may yet be a running worker: a bot records it, with no
 *  card. One that failed before any agent (a lost worktree reply) is no worker at all; one still
 *  starting is recorded when its wait settles. A reused terminal is no new worker, so it gets no card
 *  or bot record, but its Dispatch still joins the caller's group work. */
export function recordWorkerStartOutcome(
  record: (started: WorkerStarted) => void,
  outcome: unknown,
  started: Omit<WorkerStarted, 'ready' | 'workerAddress'> & {
    workerAddress: string | undefined
    reusedTerminal: boolean
  }
): void {
  const state = outcome && typeof outcome === 'object' && 'state' in outcome ? outcome.state : null
  const stage = outcome && typeof outcome === 'object' && 'stage' in outcome ? outcome.stage : null
  const { workerAddress, ...card } = started
  // A structured worker holding its brief for a still-starting agent is a worker already.
  const holdsBrief = state === 'starting' && stage === WORKER_AGENT_STARTING_STAGE
  if (workerAddress && (state === 'ready' || state === 'outcome_unknown' || holdsBrief)) {
    record({ ...card, workerAddress, ready: state === 'ready' })
  }
}
