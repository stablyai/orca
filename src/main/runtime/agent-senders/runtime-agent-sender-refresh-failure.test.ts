import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration/db/orchestration-db'
import {
  HANDLE_A,
  HOST_SCOPE_LOCAL,
  INCARNATION_ID_A,
  LAUNCH_TOKEN_A,
  LAUNCH_TOKEN_HASH_A,
  LEAF_A,
  PANE_KEY_A,
  PROCESS_INCARNATION_A,
  PTY_ID_A,
  TAB_A,
  WORKTREE_A,
  createHarness,
  createLeafRecord,
  createPtyRecord
} from './agent-sender-associations-test-fixture'

let db: OrchestrationDb

afterEach(() => {
  db.close()
  vi.restoreAllMocks()
})

describe('RuntimeAgentSenderAssociations refresh failures', () => {
  it('recovers every row, and never rejects a frame, across transient SQLite read failures', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const h = createHarness()
    db = new OrchestrationDb(':memory:')
    h.setDb(db)
    const pty = h.identity.createPty(createPtyRecord(PTY_ID_A, WORKTREE_A, INCARNATION_ID_A))
    const leaf = createLeafRecord(TAB_A, LEAF_A, WORKTREE_A, PTY_ID_A)
    h.identity.replaceLeaves(new Map([[`${TAB_A}\0${LEAF_A}`, leaf]]))
    h.identity.setHandle(HANDLE_A, {
      handle: HANDLE_A,
      runtimeId: 'runtime-test',
      rendererGraphEpoch: 0,
      worktreeId: WORKTREE_A,
      tabId: TAB_A,
      leafId: LEAF_A,
      ptyId: PTY_ID_A,
      ptyGeneration: 0
    })
    h.identity.bindLeaf(`${TAB_A}\0${LEAF_A}`, HANDLE_A)
    h.identity.setPtyLaunchIdentity(pty, LAUNCH_TOKEN_A, INCARNATION_ID_A)
    h.chats.upsert({ sessionId: 'chat-1', workspaceId: WORKTREE_A, visible: true })
    const run = db.createRun({ objective: 'o', coordinatorHandle: null, coordinatorPaneKey: null })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskSpec: 'worker',
      taskRunId: run.id,
      creator: { kind: 'system' },
      maxDepth: 2,
      startOptions: { agent: 'claude' }
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: HANDLE_A,
      paneKey: PANE_KEY_A,
      processIncarnation: PROCESS_INCARNATION_A,
      hostScope: HOST_SCOPE_LOCAL,
      launchTokenHash: LAUNCH_TOKEN_HASH_A,
      worktreeId: WORKTREE_A,
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    const identities = (read: { current: { associations: readonly { identity: string }[] } }) =>
      read.current.associations.map((row) => row.identity)
    const worker = `dispatch:${dispatch.id}`
    expect(identities(await h.readCached([]))).toEqual([HANDLE_A, worker, 'orca_session_id:chat-1'])

    const prepare = db.db.prepare.bind(db.db)
    const readDuringFailure = async (failing: RegExp) => {
      db.db.prepare = (sql: string) => {
        if (failing.test(sql)) {
          throw new Error('SQLITE_IOERR')
        }
        return prepare(sql)
      }
      try {
        return identities(await h.readCached([]))
      } finally {
        db.db.prepare = prepare
      }
    }
    // The rolled-back write leaves the history as it was but still forces a generation read.
    db.db.exec('BEGIN')
    db.db
      .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
      .run('x', dispatch.id)
    db.db.exec('ROLLBACK')
    h.chats.upsert({ sessionId: 'chat-2', workspaceId: WORKTREE_A, visible: true })
    const failedRefresh = await readDuringFailure(/FROM temp\.agent_sender_generation/)
    expect(failedRefresh).not.toContain(worker)
    expect(failedRefresh).toContain('orca_session_id:chat-2')
    expect(identities(await h.readCached([]))).toEqual([
      HANDLE_A,
      worker,
      'orca_session_id:chat-2',
      'orca_session_id:chat-1'
    ])

    // Warm: with the revision reads down the preflight cannot prove its principals reusable.
    expect(await readDuringFailure(/orchestration_cache_revisions|data_version/)).toContain(
      HANDLE_A
    )
    expect(await h.readCached([])).toEqual(await h.recomputeFresh([]))
    expect(identities(await h.readCached([]))).toContain(worker)
  })
})
