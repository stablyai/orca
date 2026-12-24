import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeService } from '../orca-runtime'
import { OrchestrationDb } from '../orchestration/db/orchestration-db'
import { projectSessionTabsForClient } from '../rpc/methods/session-tabs/session-tabs-client-projection'
import { createSessionTabsSenderDelta } from '../rpc/methods/session-tabs/session-tabs-sender-delta'
import { createMobileSessionTabsDelivery } from '../session-tabs/publication/mobile-session-tabs-delivery'
import { MobileSessionSnapshotsByWorktree } from '../session-tabs/publication/mobile-session-snapshots-by-worktree'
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
  createPtyRecord,
  normalizePublication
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
    const run = db.createRun({
      objective: 'sender-test',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskSpec: 'worker-a',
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

  it('delivers identical frames to phones and paired desktop clients across status storms and sender changes', async () => {
    const h = createHarness()
    const db = openDb()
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

    const run = db.createRun({
      objective: 'delivery-parity',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskSpec: 'worker-a',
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

    const snapshots = new MobileSessionSnapshotsByWorktree()
    const phoneFrames: RuntimeMobileSessionTabsResult[] = []
    const desktopFrames: RuntimeMobileSessionTabsResult[] = []
    const phoneSub = { listener: () => {}, clientKind: 'mobile' as const }
    const desktopSub = { listener: () => {}, clientKind: 'runtime' as const }
    const phoneStreamDelta = createSessionTabsSenderDelta().applyFrame
    const phoneWireFrames: RuntimeMobileSessionTabsResult[] = []
    let subscriptions: (typeof phoneSub | typeof desktopSub)[] = [phoneSub, desktopSub]
    const emptyHosts = {
      hasHost: () => false,
      defaultHostId: () => null,
      describeHost: () => undefined,
      describeClientHostedBrowserPage: () => undefined
    }

    const deliver = createMobileSessionTabsDelivery({
      senders: h.cached,
      listeners: () => subscriptions,
      subscribed: () => true,
      project: (frame) => frame,
      deliver: (subscription, frame) => {
        const projected = projectSessionTabsForClient(
          frame,
          subscription.clientKind,
          undefined,
          emptyHosts
        )
        if (subscription.clientKind === 'mobile') {
          phoneFrames.push(projected)
          phoneWireFrames.push(phoneStreamDelta(projected))
        } else {
          desktopFrames.push(projected)
        }
      },
      source: (worktree) => snapshots.deliverySource(worktree),
      epoch: () => 1,
      releaseHistory: () => {}
    })

    const emitStatusFrame = async (version: number, state: 'working' | 'done', title: string) => {
      const frame: RuntimeMobileSessionTabsResult = {
        worktree: WORKTREE_A,
        publicationEpoch: 'desktop:1',
        snapshotVersion: version,
        activeGroupId: null,
        activeTabId: `${TAB_A}::${LEAF_A}`,
        activeTabType: 'terminal',
        tabs: [
          {
            type: 'terminal',
            id: `${TAB_A}::${LEAF_A}`,
            title,
            parentTabId: TAB_A,
            leafId: LEAF_A,
            ptyId: PTY_ID_A,
            status: 'ready',
            terminal: HANDLE_A,
            isActive: true,
            agentStatus: {
              state,
              prompt: 'build',
              agentType: 'claude',
              paneKey: PANE_KEY_A,
              terminalHandle: HANDLE_A,
              updatedAt: version * 1_000,
              stateStartedAt: 1_000,
              stateHistory: []
            }
          }
        ]
      }
      snapshots.set(WORKTREE_A, frame)
      await deliver(frame, version)
    }

    // Status storm frames + mid-storm chat addition, plus a phone-only delivery after desktop disconnects.
    await emitStatusFrame(1, 'working', '⠋ Claude Code')
    await emitStatusFrame(2, 'working', '⠙ Claude Code')
    h.chats.upsert({ sessionId: 'chat-live', workspaceId: WORKTREE_A, visible: true })
    await emitStatusFrame(3, 'done', 'Claude Code')
    subscriptions = [phoneSub]
    h.chats.upsert({ sessionId: 'chat-phone-only', workspaceId: WORKTREE_A, visible: true })
    await emitStatusFrame(4, 'done', 'Claude Code')

    expect(phoneFrames).toHaveLength(4)
    expect(desktopFrames).toHaveLength(3)
    expect(phoneFrames.map((f) => f.agentSenderAssociations).slice(0, 3)).toEqual(
      desktopFrames.map((f) => f.agentSenderAssociations)
    )
    // Status-only ticks at the same sender revision omit the publication on the phone wire stream.
    const rev = (f: RuntimeMobileSessionTabsResult | undefined) =>
      f?.agentSenderAssociations?.revision
    expect(phoneWireFrames.map(rev)).toEqual([
      rev(phoneFrames[0]),
      undefined,
      rev(phoneFrames[2]),
      rev(phoneFrames[3])
    ])
    expect(phoneWireFrames[3]?.agentSenderAssociations?.associations).toContainEqual({
      identity: 'orca_session_id:chat-phone-only',
      paneKey: 'structured-agent-session-chat-phone-only:d9baebe1-b1c3-4537-a968-4a95c98442fb',
      worktreeId: WORKTREE_A,
      sessionId: 'chat-phone-only'
    })
    const statusOf = (f: RuntimeMobileSessionTabsResult) =>
      f.tabs[0]?.type === 'terminal' ? [f.tabs[0].title, f.tabs[0].agentStatus?.state] : null
    expect(phoneFrames.slice(0, 3).map(statusOf)).toEqual([
      ['⠋ Claude Code', 'working'],
      ['⠙ Claude Code', 'working'],
      ['Claude Code', 'done']
    ])

    const freshFinal = await h.recomputeFresh([WORKTREE_A])
    expect(desktopFrames[0]?.agentSenderAssociations?.associations).toContainEqual({
      identity: `dispatch:${dispatch.id}`,
      paneKey: PANE_KEY_A,
      worktreeId: WORKTREE_A,
      dispatchActor: true
    })
    expect(rev(desktopFrames[1])).toEqual(rev(desktopFrames[0]))
    expect(normalizePublication(phoneFrames[3]!.agentSenderAssociations!)).toEqual(
      freshFinal.byWorktree[WORKTREE_A]
    )
    expect(desktopFrames[2]?.agentSenderAssociations?.associations).toContainEqual({
      identity: 'orca_session_id:chat-live',
      paneKey: 'structured-agent-session-chat-live:45d9de08-db91-4cc8-a715-58515fd803b4',
      worktreeId: WORKTREE_A,
      sessionId: 'chat-live'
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
    const run = db2.createRun({
      objective: 'external-writer',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const { dispatch } = db2.createStartingWorkerDispatch({
      taskSpec: 'worker-ext',
      taskRunId: run.id,
      creator: { kind: 'system' },
      maxDepth: 2,
      startOptions: { agent: 'claude' }
    })
    db2.prepareStartingWorkerAuthority({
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

  it('publishes live terminal sender associations through a real OrcaRuntimeService across title updates', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const runtime = new OrcaRuntimeService(null)
    const deliveredFrames: RuntimeMobileSessionTabsResult[] = []
    const unsubscribe = runtime.onMobileSessionTabsChanged(
      (frame) => {
        deliveredFrames.push(frame)
      },
      undefined,
      'runtime'
    )
    try {
      const rowId = `${TAB_A}::${LEAF_A}`
      runtime.registerPty(PTY_ID_A, WORKTREE_A, null, {
        tabId: TAB_A,
        leafId: LEAF_A,
        incarnationId: INCARNATION_ID_A
      })
      const syncGraph = (snapshotVersion: number, title: string) =>
        runtime.syncWindowGraph(
          1,
          {
            tabs: [
              {
                tabId: TAB_A,
                worktreeId: WORKTREE_A,
                title,
                activeLeafId: LEAF_A,
                layout: { type: 'leaf', leafId: LEAF_A }
              }
            ],
            leaves: [
              {
                tabId: TAB_A,
                worktreeId: WORKTREE_A,
                leafId: LEAF_A,
                paneRuntimeId: 1,
                ptyId: PTY_ID_A,
                paneTitle: title,
                title
              }
            ],
            mobileSessionTabs: [
              {
                worktree: WORKTREE_A,
                publicationEpoch: 'real-runtime-test',
                snapshotVersion,
                activeGroupId: null,
                activeTabId: rowId,
                activeTabType: 'terminal',
                tabs: [
                  {
                    type: 'terminal',
                    id: rowId,
                    parentTabId: TAB_A,
                    leafId: LEAF_A,
                    ptyId: PTY_ID_A,
                    title,
                    isActive: true
                  }
                ]
              }
            ]
          },
          { includeAgentSenders: true }
        )

      await syncGraph(1, 'Terminal 1')
      const handle = runtime.getTerminalHandleForPaneKey(PANE_KEY_A)
      expect(handle).toBeTruthy()
      const expectedAssociation = {
        identity: handle!,
        paneKey: PANE_KEY_A,
        worktreeId: WORKTREE_A
      }

      const reply = await syncGraph(2, 'Terminal 1')
      expect(warnSpy).not.toHaveBeenCalled()
      expect(reply.agentSenderAssociations?.associations).toContainEqual(expectedAssociation)

      // Trigger real-app title-only frames without changing terminal identity.
      const beforeFrames = deliveredFrames.length
      const baseTime = 1_700_000_000_000
      runtime.onPtyData(PTY_ID_A, '\x1b]0;Build step 1\x07', baseTime)
      await vi.waitFor(() => {
        expect(deliveredFrames.length).toBeGreaterThan(beforeFrames)
      })
      const afterFirstTitle = deliveredFrames.length
      runtime.onPtyData(PTY_ID_A, '\x1b]0;Build step 2\x07', baseTime + 100)
      await vi.waitFor(() => {
        expect(deliveredFrames.length).toBeGreaterThan(afterFirstTitle)
      })

      expect(warnSpy).not.toHaveBeenCalled()
      const firstTitleFrame = deliveredFrames[afterFirstTitle - 1]!
      const secondTitleFrame = deliveredFrames.at(-1)!
      expect(firstTitleFrame.agentSenderAssociations?.associations).toContainEqual(
        expectedAssociation
      )
      expect(secondTitleFrame.agentSenderAssociations?.associations).toContainEqual(
        expectedAssociation
      )
      expect(secondTitleFrame.agentSenderAssociations?.revision).toEqual(
        firstTitleFrame.agentSenderAssociations?.revision
      )
    } finally {
      unsubscribe()
    }
  })
})
