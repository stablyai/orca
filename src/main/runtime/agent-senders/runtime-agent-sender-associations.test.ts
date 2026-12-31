import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  WORKTREE_B,
  createHarness,
  createLeafRecord,
  createPtyRecord
} from './agent-sender-associations-test-fixture'

const openDbs: OrchestrationDb[] = []
const tempDirs: string[] = []

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    db.close()
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
  vi.restoreAllMocks()
})

function openDb(dbPath = ':memory:'): OrchestrationDb {
  const db = new OrchestrationDb(dbPath)
  openDbs.push(db)
  return db
}

describe('RuntimeAgentSenderAssociations revision fast path', () => {
  it('matches a fresh uncached recompute across terminal, chat, DB, rollback, pairing, and release mutations', async () => {
    const h = createHarness()
    const worktrees = [WORKTREE_A, WORKTREE_B]

    const assertMatchesFresh = async (label: string) => {
      const actual = await h.readCached(worktrees)
      const expected = await h.recomputeFresh(worktrees)
      expect(actual, label).toEqual(expected)
      return actual
    }

    // 1. Live terminal + chat before OrchestrationDb opens.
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
    h.chats.upsert({ sessionId: 'chat-1', workspaceId: WORKTREE_A, visible: true })

    const step1 = await assertMatchesFresh('initial live terminal and chat')
    expect(step1.current.associations).toEqual([
      { identity: HANDLE_A, paneKey: PANE_KEY_A, worktreeId: WORKTREE_A },
      {
        identity: 'orca_session_id:chat-1',
        paneKey: 'structured-agent-session-chat-1:eaeb9111-b1c6-4442-a8e8-03977dbf25fb',
        worktreeId: WORKTREE_A,
        sessionId: 'chat-1'
      }
    ])

    // 2. Unchanged storm frames must stay identical.
    for (let i = 0; i < 10; i++) {
      await assertMatchesFresh(`unchanged storm ${i}`)
    }

    // 3. Open OrchestrationDb and insert worker dispatch + terminal resource + federated dispatch.
    const db = openDb()
    h.setDb(db)
    const run = db.runs.createRun({
      objective: 'sender-test',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'worker-a',
      taskRunId: run.id,
      creator: { kind: 'system' },
      maxDepth: 2,
      startOptions: { agent: 'claude' }
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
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
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (
           dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version
         ) VALUES (?, ?, ?, ?, 1)`
      )
      .run(dispatch.id, 'env-remote-1', 'Remote 1', 'env-peer-1')

    const step3 = await assertMatchesFresh('db opened before launch token attached')
    expect(step3.current.principals).toEqual([
      { peerFingerprint: 'env-peer-1', homePeerFingerprint: 'home-peer-1' }
    ])
    // Launch token not yet on PTY -> dispatch actor row not proven yet.
    expect(
      step3.current.associations.some((row) => row.identity === `dispatch:${dispatch.id}`)
    ).toBe(false)

    // 4. Attach launch token via TerminalIdentitySource.setPtyLaunchIdentity -> dispatch actor proven.
    h.identity.setPtyLaunchIdentity(pty, LAUNCH_TOKEN_A, INCARNATION_ID_A)
    const step4 = await assertMatchesFresh('launch token attached')
    expect(step4.byWorktree[WORKTREE_A].associations).toContainEqual({
      identity: `dispatch:${dispatch.id}`,
      paneKey: PANE_KEY_A,
      worktreeId: WORKTREE_A,
      dispatchActor: true
    })

    // 5. Chat-only mutation (clear lineage + new worktree chat) without terminal/DB changes.
    h.chats.upsert({
      sessionId: 'chat-1',
      workspaceId: WORKTREE_A,
      visible: false,
      clearedTo: 'chat-2'
    })
    h.chats.upsert({ sessionId: 'chat-2', workspaceId: WORKTREE_A, visible: true })
    h.chats.upsert({ sessionId: 'chat-b', workspaceId: WORKTREE_B, visible: true })
    const step5 = await assertMatchesFresh('chat clear lineage and second worktree chat')
    const chat2Row = step5.byWorktree[WORKTREE_A].associations.find(
      (row) => row.identity === 'orca_session_id:chat-1'
    )
    expect(chat2Row).toMatchObject({
      identity: 'orca_session_id:chat-1',
      worktreeId: WORKTREE_A,
      sessionId: 'chat-2'
    })
    expect(step5.byWorktree[WORKTREE_B].associations).toHaveLength(1)
    expect(step5.byWorktree[WORKTREE_B].associations[0]).toMatchObject({
      identity: 'orca_session_id:chat-b',
      worktreeId: WORKTREE_B,
      sessionId: 'chat-b'
    })

    // 6. Rolled-back transaction touching dispatch_contexts and federated_dispatches.
    db.db.exec('BEGIN')
    db.db
      .prepare('UPDATE dispatch_contexts SET status = ? WHERE id = ?')
      .run('completed', dispatch.id)
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (
           dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version
         ) VALUES (?, ?, ?, ?, 1)`
      )
      .run('disp-rolled-back', 'env-rolled-back', 'Rolled back', 'peer-rb')
    db.db.exec('ROLLBACK')
    await assertMatchesFresh('after rolled-back DB transaction')
    await assertMatchesFresh('settled fast path after rollback')

    // 7. Pairing change updates resolved principals.
    h.principalsByEnv.set('env-remote-1', {
      peerFingerprint: 'env-peer-2',
      homePeerFingerprint: 'home-peer-2'
    })
    h.bumpPairing()
    const step7 = await assertMatchesFresh('pairing updated principal')
    expect(step7.current.principals).toEqual([
      { peerFingerprint: 'env-peer-2', homePeerFingerprint: 'home-peer-2' }
    ])

    // 8. Principal error on federated_dispatches insert, then recovery on next pairing bump.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    h.setFailPrincipal(true)
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (
           dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version
         ) VALUES (?, ?, ?, ?, 1)`
      )
      .run('disp-env-2', 'env-remote-2', 'Remote 2', 'env-peer-3')
    h.principalsByEnv.set('env-remote-2', {
      peerFingerprint: 'env-peer-3',
      homePeerFingerprint: 'home-peer-3'
    })
    await h.readCached(worktrees)
    h.setFailPrincipal(false)
    h.bumpPairing()
    const step8 = await assertMatchesFresh('recovered after principal failure')
    expect(step8.current.principals).toHaveLength(2)

    // 9. peerFingerprint change.
    h.setPeerFingerprint('peer-fp-2')
    const step9 = await assertMatchesFresh('peer fingerprint updated')
    expect(step9.current.peerFingerprint).toBe('peer-fp-2')

    // 10. Launch token retirement removes dispatch actor row.
    h.identity.setPtyLaunchIdentity(pty, null, null)
    const step10 = await assertMatchesFresh('launch token retired')
    expect(
      step10.current.associations.some((row) => row.identity === `dispatch:${dispatch.id}`)
    ).toBe(false)

    // 11. releaseDerivedHistory clears cached state and next read rebuilds identically.
    h.identity.setPtyLaunchIdentity(pty, LAUNCH_TOKEN_A, INCARNATION_ID_A)
    h.cached.releaseDerivedHistory()
    const step11 = await assertMatchesFresh('rebuilt after releaseDerivedHistory')
    expect(step11.byWorktree[WORKTREE_A].associations).toContainEqual({
      identity: `dispatch:${dispatch.id}`,
      paneKey: PANE_KEY_A,
      worktreeId: WORKTREE_A,
      dispatchActor: true
    })
  })

  it('notices commits from a second SQLite connection while on the fast path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sender-ext-'))
    tempDirs.push(dir)
    const dbPath = join(dir, 'orchestration.db')
    const db1 = openDb(dbPath)
    const db2 = openDb(dbPath)

    const h = createHarness()
    h.setDb(db1)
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

    // Warm the fast path on connection 1 before any external writes.
    const initial = await h.readCached([WORKTREE_A])
    expect(initial).toEqual(await h.recomputeFresh([WORKTREE_A]))
    expect(initial.current.principals).toEqual([])
    expect(await h.readCached([WORKTREE_A])).toEqual(initial)

    // Second connection commits a worker dispatch + terminal resource; cache must notice.
    const run = db2.runs.createRun({
      objective: 'external-writer',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const { dispatch } = db2.workerStarts.createStartingWorkerDispatch({
      taskSpec: 'worker-ext',
      taskRunId: run.id,
      creator: { kind: 'system' },
      maxDepth: 2,
      startOptions: { agent: 'claude' }
    })
    db2.workerAuthority.prepareStartingWorkerAuthority({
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

    const afterWorkerWrite = await h.readCached([WORKTREE_A])
    expect(afterWorkerWrite).toEqual(await h.recomputeFresh([WORKTREE_A]))
    expect(afterWorkerWrite.byWorktree[WORKTREE_A].associations).toContainEqual({
      identity: `dispatch:${dispatch.id}`,
      paneKey: PANE_KEY_A,
      worktreeId: WORKTREE_A,
      dispatchActor: true
    })

    // Settle fast path again, then second connection inserts a federated_dispatches row.
    expect(await h.readCached([WORKTREE_A])).toEqual(afterWorkerWrite)
    db2.db
      .prepare(
        `INSERT INTO federated_dispatches (
           dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version
         ) VALUES (?, ?, ?, ?, 1)`
      )
      .run(dispatch.id, 'env-remote-1', 'Remote 1', 'env-peer-1')

    const afterPrincipalWrite = await h.readCached([WORKTREE_A])
    expect(afterPrincipalWrite).toEqual(await h.recomputeFresh([WORKTREE_A]))
    expect(afterPrincipalWrite.current.principals).toEqual([
      { peerFingerprint: 'env-peer-1', homePeerFingerprint: 'home-peer-1' }
    ])
  })
})
