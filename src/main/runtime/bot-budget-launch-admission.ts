import { botBudgetDispatchWorkEnded } from './bot-budget-active-work'
import { currentRunCoordinatorOrcaSessionId } from './orchestration/db/runs/run-coordinator-orca-session'
import { botOwnerOf } from '../bots/workspaces/bot-workspace-place'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { botBudgetAdmissionRefusal } from '#shared/bots/bot-budget-refusal'
import type { OrcaRuntimeService } from './orca-runtime'
import type { OrchestrationPartyIdentity } from '#shared/orchestration/mailbox/orchestration-party-identity'
import { resolveStructuredWorkerIdentityForSession } from './orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from './orchestration/addressing/session-lineage/canonical-orca-session-id'

export type BotBudgetLaunchScope = {
  caller?:
    | (Pick<OrchestrationPartyIdentity, 'orcaSessionId' | 'terminalHandle' | 'paneKey'> & {
        workspaceId?: string
      })
    | null
  sessionIds?: readonly string[]
  dispatchIds?: readonly (string | undefined)[]
  runIds?: readonly string[]
  handles?: readonly (string | undefined)[]
  workspaceIds?: readonly string[]
}

/** The chats and workspaces a launch came from, back through the dispatches that led to it. */
function traceBotBudgetLaunchOrigins(
  runtime: OrcaRuntimeService,
  scope: BotBudgetLaunchScope
): { sessions: Set<string>; workspaces: Set<string> } {
  const db = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  const sessions = new Set(scope.sessionIds)
  const workspaces = new Set(scope.workspaceIds)
  if (scope.caller?.workspaceId) {
    workspaces.add(scope.caller.workspaceId)
  }
  if (scope.caller?.orcaSessionId) {
    sessions.add(scope.caller.orcaSessionId)
  }
  const pending = scope.dispatchIds?.filter((id): id is string => Boolean(id)) ?? []
  const handles = [...(scope.handles ?? []), scope.caller?.terminalHandle]
  for (const runId of scope.runIds ?? []) {
    const run = db?.runs.getRun(runId)
    if (!run) {
      continue
    }
    const session = currentRunCoordinatorOrcaSessionId(run)
    if (session) {
      sessions.add(session)
    }
    if (run.coordinator_handle) {
      handles.push(run.coordinator_handle)
    }
  }

  for (const session of sessions) {
    const worker = resolveStructuredWorkerIdentityForSession(session, db)
    if (worker) {
      handles.push(worker.handle)
    }
  }
  for (const handle of handles) {
    if (!handle) {
      continue
    }
    const workspace = runtime.getTerminalWorktreeIdForHandle(handle)
    if (workspace) {
      workspaces.add(workspace)
    }
    const dispatch = db?.dispatchLookup.getLatestDispatchForTerminal(
      handle,
      scope.caller?.paneKey ?? undefined
    )
    if (dispatch) {
      pending.push(dispatch.id)
    }
  }
  traceDispatchLineage(runtime, pending, sessions, workspaces)
  return { sessions, workspaces }
}

function traceDispatchLineage(
  runtime: OrcaRuntimeService,
  dispatchIds: readonly string[],
  sessions: Set<string>,
  workspaces: Set<string>
): void {
  const db = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  const pending = [...dispatchIds]
  const seen = new Set<string>()
  for (const id of pending) {
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    const dispatch = db?.dispatches.getDispatchContextById(id)
    if (!dispatch) {
      continue
    }
    const resource = db?.workerTerminals.getWorkerTerminalResourceByOwner(id)
    const assignedWorkspace =
      resource?.worktree_id ??
      (dispatch.assignee_handle
        ? runtime.getTerminalWorktreeIdForHandle(dispatch.assignee_handle)
        : null)
    if (assignedWorkspace) {
      workspaces.add(assignedWorkspace)
    }
    if (dispatch.creator_orca_session_id) {
      sessions.add(dispatch.creator_orca_session_id)
    }
    if (dispatch.assignee_orca_session_id) {
      sessions.add(dispatch.assignee_orca_session_id)
    }
    for (const ancestor of [
      dispatch.creator_dispatch_id,
      dispatch.follow_up_of_dispatch_id,
      dispatch.retry_of_dispatch_id
    ]) {
      if (ancestor && !seen.has(ancestor)) {
        pending.push(ancestor)
      }
    }
  }
}

/** Unsupported launch paths never turn a bot's enabled budget into an unmetered escape. */
export async function botBudgetLaunchOwners(
  runtime: OrcaRuntimeService,
  scope: BotBudgetLaunchScope,
  ownerReads?: Map<string, Promise<string[]>>
): Promise<string[]> {
  if (runtime.bots.list().length === 0) {
    return []
  }
  const { sessions, workspaces } = traceBotBudgetLaunchOrigins(runtime, scope)
  const bots = new Set<string>()
  const records = sessions.size > 0 ? await runtime.openAgentSessionRecordStore() : null
  const ownersOf = (session: string): Promise<string[]> => {
    const cached = ownerReads?.get(session)
    if (cached) {
      return cached
    }
    const read = records!.botBudgets.owners(session)
    ownerReads?.set(session, read)
    return read
  }

  for (const session of sessions) {
    const owners = new Set(await ownersOf(session))
    const root = isOrcaSessionId(session) ? canonicalOrcaSessionId(session) : session
    if (root !== session) {
      for (const owner of await ownersOf(root)) {
        owners.add(owner)
      }
    }
    for (const owner of owners) {
      bots.add(owner)
    }
    if (owners.size > 0) {
      continue
    }
    const maintenance =
      runtime.lookAround.botOfLook(session) ?? runtime.lookAround.botOfTidyUp(session)
    if (maintenance) {
      bots.add(maintenance)
    }
    const workspace = records!.getConversation(session)?.location.workspaceId
    if (workspace) {
      workspaces.add(workspace)
    }
  }
  for (const workspaceId of workspaces) {
    const home = botOfHomeWorkspace(runtime.bots.list(), workspaceId)
    if (home) {
      bots.add(home.id)
    }
    const owner = botOwnerOf(runtime.requireStore(), { workspaceId }, { includeDisabledBots: true })
    if (owner?.kind === 'bot') {
      bots.add(owner.botId)
    }
  }
  return [...bots]
}

export async function requireBotBudgetLaunchAdmission(
  runtime: OrcaRuntimeService,
  scope: BotBudgetLaunchScope,
  mode: 'unsupported' | 'structured' = 'unsupported'
): Promise<string[]> {
  const bots = await botBudgetLaunchOwners(runtime, scope)
  if (bots.length === 0) {
    return bots
  }
  const store = await runtime.openAgentSessionRecordStore()
  for (const botId of bots) {
    const status = await store.botBudgets.apply({ action: 'status', botId })
    if (status.reason !== 'disabled') {
      const refusal = botBudgetAdmissionRefusal({
        ...status,
        reason:
          status.reason === 'available' && mode === 'unsupported'
            ? 'accounting_unavailable'
            : status.reason
      })
      if (refusal) {
        throw refusal
      }
    }
  }
  return bots
}

export async function recordBotBudgetUnsupportedWork(
  runtime: OrcaRuntimeService,
  botIds: readonly string[],
  sourceId: string,
  active: boolean,
  now = Date.now()
): Promise<void> {
  if (botIds.length === 0) {
    return
  }
  const store = await runtime.openAgentSessionRecordStore()
  for (const botId of botIds) {
    await store.botBudgets.markUnavailable({ botId, sourceId, now, active })
  }
}

/** Unmetered until the terminal's process ends, which closes this source. */
export async function recordBotBudgetTerminalInput(
  runtime: OrcaRuntimeService,
  botIds: readonly string[],
  ptyId: string | undefined
): Promise<void> {
  const { budgetCoverage, records } = runtime.parts
  const sourceId =
    ptyId && budgetCoverage.activeSource(ptyId, records.ptysById.get(ptyId)?.incarnationId)
  if (sourceId) {
    await recordBotBudgetUnsupportedWork(runtime, botIds, sourceId, true)
  }
}

export async function refreshBotBudgetDispatchCoverage(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  knownOwners?: readonly string[]
): Promise<void> {
  if (runtime.bots.list().length === 0) {
    return
  }
  const observedAt = Date.now()
  const db = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  const dispatch = db?.dispatches.getDispatchContextById(dispatchId)
  if (!db || !dispatch) {
    return
  }
  const sourceId = `dispatch:${dispatchId}`
  if (botBudgetDispatchWorkEnded(db, dispatchId)) {
    const store = await runtime.openAgentSessionRecordStore()
    await store.botBudgets.endUnavailable({ sourceId, now: observedAt })
    return
  }
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
  const active =
    dispatch.status === 'pending' ||
    dispatch.status === 'dispatched' ||
    (resource !== undefined && resource.release_state !== 'released')
  if (active) {
    const owners =
      knownOwners ?? (await botBudgetLaunchOwners(runtime, { dispatchIds: [dispatchId] }))
    await recordBotBudgetUnsupportedWork(runtime, owners, sourceId, true, observedAt)
  }
}
