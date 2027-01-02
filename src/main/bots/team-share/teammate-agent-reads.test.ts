// What a teammate reads of the shared agent by naming it: a check missed here hands out the work of the
// owner's other agents, or to a Member of other people's chats; a field too many, what else is there.
import { afterEach, expect, it, vi } from 'vitest'
import {
  orchestrationDbFile,
  orchestrationReader
} from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-protocol'
import type { SessionDispatches } from '../../runtime/orchestration/db/remote-owned/remote-session-workers'
import { matesComputer, rig, saveTeam, team } from './team-member-rig.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { B, O } from './teammate-tabs.test-support'

withTeamSharingOn()
afterEach(() => {
  vi.restoreAllMocks()
  closeOrchestrationReader()
})

it('reads the workers of the bot’s chats alone, and a Member of the chats they see', async () => {
  const r = await rig()
  await saveTeam(r, team('admin'))
  const mate = await matesComputer(r)
  // The records are read on another thread, which tests don't build: here a call let through ends at it.
  vi.spyOn(orchestrationReader(), 'read').mockRejectedValue(new Error('let through'))
  const letThrough = { ok: false, error: { message: 'let through' } }
  const notFound = { ok: false, error: { code: 'not_found' } }
  for (const [saved, ofTheOwnersChat] of [
    [team('admin'), letThrough],
    [team('member'), notFound]
  ] as const) {
    await saveTeam(r, saved)
    const workersOf = (session: string) => mate.call('orchestration.sessionWorkers', { session })
    expect(await workersOf(B)).toMatchObject(letThrough)
    expect(await workersOf(O)).toMatchObject(ofTheOwnersChat)
    expect(await workersOf('not-the-agents')).toMatchObject(notFound)
  }
})

it('sends a teammate the status of a local and a remote worker, and no path, text or command', async () => {
  const r = await rig()
  await saveTeam(r, team('member'))
  const mate = await matesComputer(r)
  const db = r.runtime.parts.orchestration.getOrchestrationDb()
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'SPEC', taskTitle: 'TITLE' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'terminal', handle: 'term_secret' },
    maxDepth: 50,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.dispatchCompletion.failDispatch(dispatch.id, 'FAILURE /Users/secret', {
    workerProcessExited: true
  })
  db.db
    .prepare(
      `UPDATE dispatch_contexts SET creator_orca_session_id = ?, progress_note = 'NOTE' WHERE id = ?`
    )
    .run(B, dispatch.id)
  db.db
    .prepare(
      `INSERT INTO remote_dispatches (dispatch_id, conversation_id, run_id, environment_id, task_id,
         status, worker_state, agent, last_report, progress_note, creator_orca_session_id, worktree_id, created_at)
       VALUES ('remote-1', 'conv', 'run_secret', 'env-secret', 'task_secret', 'dispatched', 'ready',
         'claude', 'REPORT', 'NOTE', ?, 'repo::/Users/secret/tree', '2099-01-01 00:00:00')`
    )
    .run(B)
  // The reader's own code without its thread; the remote worker also rests on a command.
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (connection, read, args) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` arrive as one correlated pair.
    const request = {
      id: 1,
      path: orchestrationDbFile(connection),
      read,
      args
    } as OrchestrationReaderRequest
    const response = handleOrchestrationRead(request)
    if (!response.ok) {
      throw new Error(response.error)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the listing carries `paired`.
    const { paired } = response.value as Partial<SessionDispatches>
    for (const worker of paired?.workers ?? []) {
      worker.backgroundWait = { since: 5, commands: ['COMMAND'] }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader answers `read` with its own value type.
    return response.value as never
  })

  const answer = await mate.call('orchestration.sessionWorkers', { session: B })

  const blank = {
    taskId: '',
    runId: '',
    title: '',
    worktreeId: null,
    address: null,
    paneKey: null,
    chatSessionId: null,
    startedAt: expect.any(Number)
  }
  expect(answer).toMatchObject({ ok: true })
  // Whole rows: any other field fails here.
  expect(answer.ok && answer.result).toEqual({
    workers: [
      {
        ...blank,
        dispatchId: 'remote-1',
        agent: 'claude',
        state: 'unverifiable',
        activity: 'unknown',
        backgroundWait: { since: 5, commands: [] },
        pendingQuestion: false,
        liveness: 'unverifiable',
        host: 'remote',
        settledAt: null
      },
      {
        ...blank,
        dispatchId: dispatch.id,
        agent: 'codex',
        state: 'failed',
        activity: 'unknown',
        pendingQuestion: false,
        liveness: 'exited',
        host: 'local',
        settledAt: expect.any(Number)
      }
    ],
    workerNotices: true
  })
})
