// Starting a worker in a test rig the way worker-start places one: its Dispatch first, then its
// chat, for the person that Run names.
import { randomUUID } from 'node:crypto'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { createStructuredWorkerSessionForWorktree } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import type { DispatchCreator } from '../../runtime/orchestration/db/dispatch-depth'
import { workerTabPerson } from './chat-tab-person'
import { dispatchStarterOf } from './dispatch-starter'
import type { RpcCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { stubUserData, TEAMMATE, type rig } from './teammate-tabs.test-support'

type Rig = Awaited<ReturnType<typeof rig>>

export const bot = (r: Rig) => r.runtime.bots.list().find((entry) => entry.id === TEAMMATE.botId)!

export const sessionCreator = (sessionId: string): DispatchCreator => {
  if (!isOrcaSessionId(sessionId)) {
    throw new Error(`not a session id: ${sessionId}`)
  }
  return { kind: 'session', orcaSessionId: sessionId }
}

/** A worker the way a dispatch places it: its Dispatch first, stamped with its starter as
 *  worker-start stamps it (`scope`: the caller's; the owner's when absent), its tab person from that. */
export async function startWorker(
  r: Rig,
  creator: DispatchCreator,
  worktreeId = r.workspace,
  scope?: RpcCallerScope
) {
  stubUserData()
  const db = r.runtime.getOrchestrationDb()
  const task = db.createTask({ runId: 'run_legacy_local', spec: `work-${randomUUID()}` })
  // A coordinator Run's Dispatch carries the starter its Run was stamped with.
  const starter =
    creator.starter ?? dispatchStarterOf(r.runtime, r.runtime.bots.list(), creator, scope)
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: `pending-${task.id}`,
    creator: { ...creator, starter },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  const created = await createStructuredWorkerSessionForWorktree({
    runtime: r.runtime,
    worktreeId,
    agent: 'codex',
    dispatchId: dispatch.id,
    effects: [],
    person: workerTabPerson(r.runtime.bots.list(), dispatch, worktreeId)
  })
  // As the start binds its Dispatch to the worker it made.
  db.db
    .prepare('UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ? WHERE id = ?')
    .run(created.identity.handle, created.identity.paneKey, dispatch.id)
  return created.identity
}

export const hostChatsOf = async (r: Rig, worktreeId: string) =>
  (await r.runtime.listMobileSessionTabs(worktreeId)).tabs.flatMap((tab) =>
    tab.type === 'agent-session' ? [tab.sessionId] : []
  )
