// Starting a worker in a test rig the way worker-start places one: its Dispatch first, then its
// chat, for the person that Run names.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { createStructuredWorkerSessionForWorktree } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import type { DispatchCreator } from '../../runtime/orchestration/db/dispatch-depth'
import { workerTabPerson } from './chat-tab-person'
import { stubUserData, TEAMMATE, type rig } from './teammate-tabs.test-support'

type Rig = Awaited<ReturnType<typeof rig>>

export const bot = (r: Rig) => r.runtime.bots.list().find((entry) => entry.id === TEAMMATE.botId)!

export const sessionCreator = (sessionId: string): DispatchCreator => {
  if (!isOrcaSessionId(sessionId)) {
    throw new Error(`not a session id: ${sessionId}`)
  }
  return { kind: 'session', orcaSessionId: sessionId }
}

/** A worker the way a dispatch places it: its Dispatch first, its tab person from that Run. */
export async function startWorker(r: Rig, creator: DispatchCreator, worktreeId = r.workspace) {
  stubUserData()
  const db = r.runtime.getOrchestrationDb()
  const task = db.createTask({ runId: 'run_legacy_local', spec: `work-${randomUUID()}` })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: `pending-${task.id}`,
    creator,
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  const created = await createStructuredWorkerSessionForWorktree({
    runtime: r.runtime,
    worktreeId,
    agent: 'codex',
    dispatchId: dispatch.id,
    effects: [],
    person: workerTabPerson(r.runtime, r.runtime.bots.list(), dispatch, worktreeId)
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

/** The host's terminals start as the desktop's do: each spawn a live process under the id it was
 *  asked for, else one the daemon names in the workspace, recorded as it starts (before it
 *  registers); a kill its exit. */
export function startTerminalsOnTheHost(r: Rig) {
  r.runtime['graphStatus'] = 'ready'
  r.runtime.setPtyController({
    spawn: async ({ sessionId, worktreeId }) => {
      const id = sessionId ?? `${worktreeId}@@${randomUUID()}`
      r.runtime.vouchSpawnedTerminal(id)
      return { id }
    },
    write: () => true,
    kill: (ptyId) => {
      void r.runtime.onPtyExit(ptyId, 0)
      return true
    },
    getForegroundProcess: async () => null
  })
}

/** A terminal a device opens in the rig's workspace, ready to attach by its handle. */
export async function openTerminal(
  r: Rig,
  deviceId: string
): Promise<{ id: string; ptyId: string; terminal: string }> {
  const opened = await r.call(deviceId, 'session.tabs.createTerminal', {
    worktree: `id:${r.workspace}`
  })
  return z
    .object({ tab: z.looseObject({ id: z.string(), ptyId: z.string(), terminal: z.string() }) })
    .parse(opened).tab
}
