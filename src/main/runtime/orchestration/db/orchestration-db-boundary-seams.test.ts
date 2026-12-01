import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../shared/agent-session/identity/orca-session-address'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from './orchestration-db'
import { BotGroupStore } from '../../../bots/bot-group-store'
import { botGroupRoomMailAddress } from '../../../../shared/bots/bot-group-room-mail'
import { RuntimeOrchestrationHotPathProjection } from '../projection/runtime-orchestration-hot-path-projection'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../terminal-authority/structured-sessions/structured-worker-identity'
import { RuntimeAgentSenderAssociations } from '../../agent-senders/runtime-agent-sender-associations'
import type { OrchestrationDbChangeEvent } from './orchestration-db-change-events'

const openDbs: OrchestrationDb[] = []

function openDb(): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  return db
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close()
  }
})

describe('OrchestrationDb PR 1 boundary seams', () => {
  it('seals BotGroupStore SQL behind OrchestrationDb methods without exposing a raw db handle', () => {
    const db = openDb()
    const store = new BotGroupStore(db)
    expect('db' in store).toBe(false)

    store.put({
      id: 'group-1',
      name: 'Test Group',
      hostId: 'local',
      revision: 1,
      folder: 'test-group',
      folderWorkspaceId: 'folder-1',
      members: [{ botId: 'bot-1', sessionId: 'sess-1' }],
      replyMode: { kind: 'all' },
      createdAt: 1_700_000_000_000
    })
    expect(db.botGroupExists('group-1')).toBe(true)
    expect(store.get('group-1').name).toBe('Test Group')

    store.append({
      id: 'mail:sess-1:msg-1',
      groupId: 'group-1',
      author: { kind: 'owner' },
      text: 'hello',
      createdAt: 1_700_000_000_001,
      turns: [
        {
          botId: 'bot-1',
          botName: 'Bot 1',
          avatar: null,
          agent: 'codex',
          sessionId: 'sess-1',
          operationId: 'op-1'
        }
      ]
    })
    expect(store.mailLine('sess-1', 'msg-1')?.id).toBe('mail:sess-1:msg-1')

    const run = db.createRun({
      objective: 'room mail',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab:coord'
    })
    db.insertMessage({
      runId: run.id,
      from: 'term_coord',
      to: botGroupRoomMailAddress('group-1'),
      subject: 'answer',
      type: 'status',
      body: 'answer',
      threadId: 'req-1'
    })
    expect(db.listBotGroupIdsWithUnreadRoomMail()).toEqual(['group-1'])
    expect(db.listUnreadBotGroupRoomMail(botGroupRoomMailAddress('group-1'))).toHaveLength(1)
  })

  it('splits auto-release claiming into list, runtime filter, and CAS commit', () => {
    const db = openDb()
    const run = db.createRun({
      objective: 'auto-release split',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab:coord'
    })
    const makeDueWorker = (suffix: string) => {
      const task = db.createTask({ runId: run.id, spec: `task ${suffix}` })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: `worker-${suffix}`,
        assigneePaneKey: `tab:leaf-${suffix}`,
        creator: { kind: 'system' },
        maxDepth: 2
      })
      const resource = db.createWorkerTerminalResourceStatement({
        dispatchId: dispatch.id,
        terminalHandle: `worker-${suffix}`,
        paneKey: `tab:leaf-${suffix}`,
        processIncarnation: `inc-${suffix}`,
        worktreeId: 'wt-1',
        hostScope: 'local',
        ownership: 'owned'
      })
      db.db
        .prepare(
          `INSERT INTO worker_dispatches (
            dispatch_id, state, agent_terminal_handle, worktree_id, created_at, updated_at
          ) VALUES (?, 'succeeded', ?, 'wt-1', datetime('now'), datetime('now'))`
        )
        .run(dispatch.id, `worker-${suffix}`)
      db.completeDispatch(dispatch.id)
      db.armWorkerTerminalAutoReleaseStatement(dispatch.id, 1_000)
      return { dispatch, resource }
    }

    const first = makeDueWorker('1')
    const second = makeDueWorker('2')
    const third = makeDueWorker('3')
    const dueNow = 10_000_000

    const due = db.listDueWorkerTerminalAutoReleases(dueNow)
    expect(due.map((row) => row.id).sort()).toEqual(
      [first.resource.id, second.resource.id, third.resource.id].sort()
    )

    // Simulate runtime filtering: first is in-turn (suspended), second is concurrently user-owned before commit.
    db.suspendWorkerTerminalAutoRelease(first.resource.pane_key!)
    db.db
      .prepare("UPDATE worker_terminal_resources SET ownership_state = 'user_owned' WHERE id = ?")
      .run(second.resource.id)

    const claimed = db.commitWorkerTerminalAutoReleaseClaims(
      [first.resource.id, second.resource.id, third.resource.id],
      dueNow
    )
    expect(claimed).toBe(1)
    expect(db.getWorkerTerminalResource(first.resource.id)?.release_state).toBe('not_requested')
    expect(db.getWorkerTerminalResource(second.resource.id)?.release_state).toBe('not_requested')
    expect(db.getWorkerTerminalResource(third.resource.id)?.release_state).toBe('requested')
  })

  it('batches post-commit change events and respects the mailReadWanted boolean flag', async () => {
    const db = openDb()
    const batches: (readonly OrchestrationDbChangeEvent[])[] = []
    db.onChangeEvents((events) => {
      batches.push(events)
    })

    const run = db.createRun({
      objective: 'events',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab:coord'
    })
    const task = db.createTask({ runId: run.id, spec: 'worker' })

    // Events inside an open transaction must not fire until after COMMIT.
    const creatorSessionId = createOrcaSessionId(randomUUID)
    db.db.exec('BEGIN IMMEDIATE')
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'worker-1',
      creator: { kind: 'session', orcaSessionId: creatorSessionId },
      maxDepth: 2
    })
    db.flushChangeEvents()
    expect(batches).toEqual([])
    db.db.exec('COMMIT')

    await Promise.resolve()
    expect(batches).toHaveLength(1)
    expect(batches[0]?.some((e) => e.kind === 'workerStatus' && e.dispatchId === dispatch.id)).toBe(
      true
    )
    expect(
      batches[0]?.some(
        (e) => e.kind === 'sessionWorkers' && e.sessionIds.includes(creatorSessionId)
      )
    ).toBe(true)

    // mailReadWanted=false suppresses mailRead events; true emits them post-commit.
    const msg1 = db.insertMessage({
      runId: run.id,
      from: 'term_coord',
      to: 'worker-1',
      subject: 'one',
      type: 'status',
      body: 'one'
    })
    const msg2 = db.insertMessage({
      runId: run.id,
      from: 'term_coord',
      to: 'worker-1',
      subject: 'two',
      type: 'status',
      body: 'two'
    })
    batches.length = 0
    db.setMailReadWanted(false)
    db.markAsRead([msg1.id], { kind: 'orca' })
    await Promise.resolve()
    expect(batches.flat().some((e) => e.kind === 'mailRead')).toBe(false)

    db.setMailReadWanted(true)
    db.markAsRead([msg2.id], { kind: 'orca' })
    await Promise.resolve()
    expect(
      batches.flat().some((e) => e.kind === 'mailRead' && e.mailboxes.includes('worker-1'))
    ).toBe(true)
  })

  it('serves hot-path projection checks from memory with zero SQLite queries', async () => {
    const db = openDb()
    const projection = new RuntimeOrchestrationHotPathProjection()
    projection.attach(db)
    expect(projection.hasAnyDispatchContexts()).toBe(false)

    const run = db.createRun({
      objective: 'hot path',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab:coord'
    })
    const task = db.createTask({ runId: run.id, spec: 'worker' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'worker-1',
      assigneePaneKey: 'tab:pane-1',
      creator: { kind: 'system' },
      maxDepth: 2
    })
    db.createWorkerTerminalResourceStatement({
      dispatchId: dispatch.id,
      terminalHandle: 'worker-1',
      paneKey: 'tab:pane-1',
      processIncarnation: 'inc-1',
      worktreeId: 'wt-1',
      hostScope: 'local',
      ownership: 'owned'
    })
    await Promise.resolve()

    const prepareSpy = vi.spyOn(db.db, 'prepare')
    expect(projection.hasAnyDispatchContexts()).toBe(true)
    expect(projection.getActiveDispatch(dispatch.id)?.assignee_handle).toBe('worker-1')
    expect(projection.getPaneWorkerAuthority('tab:pane-1')?.dispatchId).toBe(dispatch.id)
    expect(projection.isChatMailbox('run:nonexistent')).toBe(false)
    expect(prepareSpy).not.toHaveBeenCalled()
    prepareSpy.mockRestore()

    // Deleting settled/inactive rows must not trigger a full snapshot reseed.
    db.completeDispatch(dispatch.id)
    await Promise.resolve()
    const snapshotSpy = vi.spyOn(db, 'readHotPathProjectionSnapshot')
    db.db.prepare('DELETE FROM dispatch_contexts WHERE id = ?').run(dispatch.id)
    await Promise.resolve()
    expect(snapshotSpy).not.toHaveBeenCalled()
    snapshotSpy.mockRestore()
    projection.detach()
  })

  it('keeps successor handle and incarnation entries across a successor-first ownership transfer batch', async () => {
    const db = openDb()
    const projection = new RuntimeOrchestrationHotPathProjection()
    projection.attach(db)

    const sessionId = createOrcaSessionId(randomUUID)
    const handle = mintStructuredWorkerHandle()
    const paneKey = mintStructuredWorkerPaneKey(sessionId)
    const incarnation = structuredWorkerProcessIncarnation(sessionId)
    const hostScope = JSON.stringify({ kind: 'local', hostId: LOCAL_EXECUTION_HOST_ID })
    const conversation = {
      sessionId,
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID, wslDistro: null },
      ownerObservation: { claimStatus: 'live' },
      conversationCommand: null,
      providerHandleChain: []
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structured worker custody reads only these store methods on the test session record.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: (id: string) => (id === sessionId ? conversation : null),
          listConversations: () => [conversation],
          getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [sessionId] })
        }
      }
    } as never)

    try {
      const run = db.createRun({
        objective: 'ownership transfer',
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: 'tab:coord'
      })
      const task1 = db.createTask({ runId: run.id, spec: 'first worker' })
      const dispatch1 = db.createDispatchContext({
        taskId: task1.id,
        assigneeHandle: handle,
        assigneePaneKey: paneKey,
        creator: { kind: 'system' },
        maxDepth: 2
      })
      const resource = db.createWorkerTerminalResourceStatement({
        dispatchId: dispatch1.id,
        terminalHandle: handle,
        paneKey,
        processIncarnation: incarnation,
        worktreeId: 'wt-1',
        hostScope,
        ownership: 'owned'
      })
      await Promise.resolve()

      db.completeDispatch(dispatch1.id)
      await Promise.resolve()
      const task2 = db.createTask({ runId: run.id, spec: 'successor worker' })

      // Production transfer transaction inserts the successor dispatch before transferring the
      // resource, so the post-commit batch visits the successor before the prior owner.
      db.db.exec('BEGIN IMMEDIATE')
      const dispatch2 = db.createDispatchContext({
        taskId: task2.id,
        assigneeHandle: handle,
        assigneePaneKey: paneKey,
        creator: { kind: 'system' },
        maxDepth: 2
      })
      db.transferWorkerTerminalResourceStatement({
        resourceId: resource.id,
        toDispatchId: dispatch2.id,
        terminalHandle: handle,
        paneKey,
        processIncarnation: incarnation,
        hostScope
      })
      db.db.exec('COMMIT')
      await Promise.resolve()

      expect(projection.getPaneWorkerAuthority(paneKey)?.dispatchId).toBe(dispatch2.id)

      // Cold registry forces durable rehydration through terminalByHandle.
      structuredWorkerIdentities.forget(handle)
      expect(projection.isLiveStructuredAgent(handle)).toBe(true)

      // Cold registry again forces durable rehydration through terminalByIncarnation.
      structuredWorkerIdentities.forget(handle)
      expect(projection.isChatMailbox(formatOrcaSessionAddress(sessionId))).toBe(true)
    } finally {
      structuredWorkerIdentities.forget(handle)
      setStructuredAgentSessionHost(null)
      projection.detach()
    }
  })

  it('caches the prepared statement for listBotGroupRemoteAnswerMessages across repeated asks', () => {
    const db = openDb()
    const store = new BotGroupStore(db)
    expect(store.remoteAsksIndexed).toBe(true)
    const prepareSpy = vi.spyOn(db.db, 'prepare')
    for (let i = 0; i < 10; i += 1) {
      expect(db.listBotGroupRemoteAnswerMessages('bot_group:g1', 'env-1', `req-${i}`)).toEqual([])
    }
    const preparedStatements = new Set(prepareSpy.mock.results.map((result) => result.value))
    expect(preparedStatements.size).toBe(1)
    prepareSpy.mockRestore()
  })

  it('reads sender DB snapshot during withPreparedPublication async prep so build() executes zero SQLite queries', async () => {
    const db = openDb()
    const senders = new RuntimeAgentSenderAssociations({
      getDb: () => db,
      getLeaves: () => [],
      getPtys: () => [],
      paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
      makePaneKey: (leaf) => `${leaf.tabId}:${leaf.leafId}`,
      getWorktreeId: () => null,
      getHandleForPaneKey: () => null,
      getPaneKey: () => null,
      getDispatchAuthority: () => null,
      getAgentStatusSnapshot: () => [],
      getAgentStatusForPaneKey: () => [],
      getSessionRecords: () => null,
      readLeafHandle: () => null,
      readPtyHandles: () => () => null,
      peerFingerprint: () => undefined,
      pairingGeneration: () => 0,
      principal: () => undefined
    })

    const prepareSpy = vi.spyOn(db.db, 'prepare')
    await senders.withPreparedPublication(() => {
      prepareSpy.mockClear()
      const publication = senders.build()
      expect(prepareSpy).not.toHaveBeenCalled()
      return publication
    })
    prepareSpy.mockRestore()
  })

  it('skips pane walks and leaves workerHistory empty when a consumer is unadmitted or bails', async () => {
    const db = openDb()
    let getLeavesCalls = 0
    const senders = new RuntimeAgentSenderAssociations({
      getDb: () => db,
      getLeaves: () => {
        getLeavesCalls += 1
        return []
      },
      getPtys: () => [],
      paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
      makePaneKey: (leaf) => `${leaf.tabId}:${leaf.leafId}`,
      getWorktreeId: () => null,
      getHandleForPaneKey: () => null,
      getPaneKey: () => null,
      getDispatchAuthority: () => null,
      getAgentStatusSnapshot: () => [],
      getAgentStatusForPaneKey: () => [],
      getSessionRecords: () => null,
      readLeafHandle: () => null,
      readPtyHandles: () => () => null,
      peerFingerprint: () => undefined,
      pairingGeneration: () => 0,
      principal: () => undefined
    })

    // Unadmitted consumer (stale epoch / unsubscribed): 0 pane walks, 0 history reads.
    let consumed = false
    await senders.withPreparedPublication(
      () => {
        consumed = true
      },
      { canConsume: () => false }
    )
    expect(consumed).toBe(true)
    expect(getLeavesCalls).toBe(0)
    expect(senders.workForTest().historyReads).toBe(0)

    // Consumer that bails without calling build() releases any prepared history.
    const releaseSpy = vi.spyOn(senders, 'releaseDerivedHistory')
    await senders.withPreparedPublication(() => {
      // Intentionally bail without calling build().
    })
    expect(releaseSpy).toHaveBeenCalledTimes(1)
    releaseSpy.mockRestore()

    // Live consumer still builds normally with zero SQLite reads inside build().
    const prepareSpy = vi.spyOn(db.db, 'prepare')
    const built = await senders.withPreparedPublication(
      () => {
        prepareSpy.mockClear()
        const result = senders.build()
        expect(prepareSpy).not.toHaveBeenCalled()
        return result
      },
      { canConsume: () => true }
    )
    expect(built.associations).toEqual([])
    prepareSpy.mockRestore()
  })
})
