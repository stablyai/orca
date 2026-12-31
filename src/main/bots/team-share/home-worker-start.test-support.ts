// Starting a worker in a test rig the way worker-start places one: its Dispatch first, then its
// chat, for the person that Run names.
import type { AgentLaunchPreferences } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { randomUUID } from 'node:crypto'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import {
  createExistingWorktreeWorkerTerminal,
  createStructuredWorkerSessionForWorktree
} from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import type { DispatchCreator } from '../../runtime/orchestration/db/dispatch-depth'
import { workerTabPerson } from './chat-tab-person'
import { dispatchStarterOf } from './dispatch-starter'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { stubUserData, TEAMMATE, type rig } from './teammate-tabs.test-support'

type Rig = Awaited<ReturnType<typeof rig>>

export const bot = (r: Rig) =>
  r.runtime.parts.bots.records.list().find((entry) => entry.id === TEAMMATE.botId)!

export const sessionCreator = (sessionId: string): DispatchCreator => {
  if (!isOrcaSessionId(sessionId)) {
    throw new Error(`not a session id: ${sessionId}`)
  }
  return { kind: 'session', orcaSessionId: sessionId }
}

/** A Dispatch stamped with its starter as worker-start stamps it (`scope`: the caller's; the
 *  owner's when absent), still to be bound to the worker it places. */
export function stampedDispatch(r: Rig, creator: DispatchCreator, scope?: RpcCallerScope) {
  stubUserData()
  const db = r.runtime.parts.orchestration.getOrchestrationDb()
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: `work-${randomUUID()}` })
  // A coordinator Run's Dispatch carries the starter its Run was stamped with.
  const starter =
    creator.starter ??
    dispatchStarterOf(r.runtime, r.runtime.parts.bots.records.list(), creator, scope)
  return db.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: `pending-${task.id}`,
    creator: { ...creator, starter },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
}

/** As the start binds its Dispatch to the worker it made. */
function bindDispatch(r: Rig, dispatchId: string, handle: string, paneKey: string | undefined) {
  r.runtime.parts.orchestration
    .getOrchestrationDb()
    .db.prepare(
      'UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ? WHERE id = ?'
    )
    .run(handle, paneKey ?? null, dispatchId)
}

/** A chat worker the way a dispatch places it: its Dispatch first, then its chat, for the person
 *  that Run names. */
export async function placeWorker(
  r: Rig,
  creator: DispatchCreator,
  worktreeId = r.workspace,
  launchPreferences?: AgentLaunchPreferences
) {
  const dispatch = stampedDispatch(r, creator)
  const created = await createStructuredWorkerSessionForWorktree({
    runtime: r.runtime,
    worktreeId,
    agent: 'codex',
    dispatchId: dispatch.id,
    parentPermission: undefined,
    launchPreferences,
    effects: [],
    person: workerTabPerson(r.runtime.parts.bots.records.list(), dispatch, worktreeId)
  })
  const worker = created.identity
  return {
    worker,
    bind: () => bindDispatch(r, dispatch.id, worker.handle, worker.paneKey)
  }
}

/** A terminal worker the way a dispatch places it: its Dispatch first, then its terminal, for the
 *  person that Run names (refused, `worker_starter_unknown`, when that is no one). */
export async function startTerminalWorker(
  r: Rig,
  creator: DispatchCreator,
  worktreeId = r.workspace,
  scope?: RpcCallerScope
) {
  const dispatch = stampedDispatch(r, creator, scope)
  const terminal = await createExistingWorktreeWorkerTerminal({
    runtime: r.runtime,
    worktreeId,
    agent: 'codex',
    title: `worker-${dispatch.task_id}`,
    effects: [],
    person: workerTabPerson(r.runtime.parts.bots.records.list(), dispatch, worktreeId)
  })
  bindDispatch(r, dispatch.id, terminal.handle, terminal.paneKey ?? undefined)
  return { ...terminal, dispatchId: dispatch.id }
}

export const hostChatsOf = async (r: Rig, worktreeId: string) =>
  (await r.runtime.parts.tabs.listMobileSessionTabs(worktreeId)).tabs.flatMap((tab) =>
    tab.type === 'agent-session' ? [tab.sessionId] : []
  )
