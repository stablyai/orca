import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { ORCHESTRATION_SESSION_WORKERS_LIMIT } from '#shared/orchestration-session-workers'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-links'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader,
  handleOrchestrationRead
} from '../../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-protocol'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { LOCAL_CONNECTOR_WORKER_CANDIDATES_SQL } from '../../runtime/orchestration/db/dispatch-context/local-connector-worker-read'
import { openBotDeepLink } from './bot-deep-link-open'

const BOT_ID = 'bot-1'
const PARENT_WORKTREE = 'folder:bot-home-1'
const CONVERSATION = { source: 'slack' as const, externalId: 'C123:1700000000.000100' }
const PARENT_SESSION = testOrcaSessionId('01950000-0000-7000-8000-000000000101')
const OTHER_PARENT_SESSION = testOrcaSessionId('01950000-0000-7000-8000-000000000102')

let dir: string
let filename: string
let db: OrchestrationDb

function createLinkStore(sessionId: OrcaSessionId = PARENT_SESSION): ExternalConversationLinkStore {
  const link = {
    source: CONVERSATION.source,
    externalId: CONVERSATION.externalId,
    paneKey: `chat:${sessionId}`,
    sessionId,
    agent: 'codex' as const,
    bot: { botId: BOT_ID, kind: 'bot' as const },
    createdAt: 1_700_000_000_000
  }
  return {
    getRepos: () => [],
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getAllWorktreeMeta: () => ({}),
    getAllWorktreeMetaForHost: () => ({}),
    getFolderWorkspaces: () => [{ id: 'bot-home-1', externalConversations: [link] }]
  }
}

function createRuntime(): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deep-link worker lookup reads only the orchestration DB and (pre-fix) empty fleet status snapshots.
  return {
    parts: {
      orchestration: {
        getOrchestrationDb: () => db,
        getOrchestrationFleetAgentStatusSnapshot: () => []
      },
      host: { getAgentStatusSnapshotFn: null }
    }
  } as unknown as OrcaRuntimeService
}

function installReaderBridge(): void {
  let id = 0
  vi.spyOn(orchestrationReader(), 'read').mockImplementation(async (_connection, read, args) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `read` and `args` arrive as one correlated pair.
    const request = { id: (id += 1), path: filename, read, args } as OrchestrationReaderRequest
    const response = structuredClone(handleOrchestrationRead(structuredClone(request)))
    if (!response.ok) {
      throw new Error(response.error)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reader responds with the matching value type.
    return response.value as never
  })
}

function createStructuredWorker(params: {
  creator: OrcaSessionId
  workerSessionId: OrcaSessionId
  worktreeId: string
  connector?: boolean
  hostScope?: string | null
  paneKey?: string
  finish?: boolean
}): { dispatchId: string; handle: string } {
  const task = db.tasks.createTask({
    runId: 'run_legacy_local',
    spec: `task ${params.workerSessionId}`,
    taskTitle: `task ${params.workerSessionId}`
  })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: {
      kind: 'session',
      orcaSessionId: params.creator,
      ...(params.connector ? { turnSource: 'connector' as const } : {})
    },
    maxDepth: 50,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  const handle = mintStructuredWorkerHandle()
  const paneKey = params.paneKey ?? mintStructuredWorkerPaneKey(params.workerSessionId)
  const hostScope =
    params.hostScope === undefined
      ? JSON.stringify({ kind: 'local', hostId: 'local' })
      : params.hostScope
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle,
    paneKey,
    processIncarnation: structuredWorkerProcessIncarnation(params.workerSessionId),
    worktreeId: params.worktreeId,
    effects: [],
    setupState: 'ready',
    hostScope,
    terminalOwnership: 'created'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  if (params.finish !== false) {
    db.dispatchCompletion.completeDispatch(dispatch.id)
  }
  return { dispatchId: dispatch.id, handle }
}

function insertRemoteDispatches(creator: OrcaSessionId, count: number): void {
  const stmt = db.db.prepare(
    `INSERT INTO remote_dispatches (
       dispatch_id, conversation_id, run_id, environment_id, task_id,
       status, worker_state, agent, created_at, updated_at,
       creator_orca_session_id, creator_turn_source, worktree_id
     ) VALUES (?, 'conv-remote', 'run_legacy_local', 'env-paired-1', ?, 'completed', 'succeeded', 'codex', ?, ?, ?, NULL, 'wt-remote')`
  )
  for (let i = 0; i < count; i += 1) {
    const stamp = `2099-01-01 00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`
    stmt.run(`remote_disp_${i}`, `remote_task_${i}`, stamp, stamp, creator)
  }
}

describe('openBotDeepLink local worker resolution', () => {
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'orca-bot-deep-link-open-'))
    filename = path.join(dir, 'orchestration.db')
    db = new OrchestrationDb(filename)
    structuredWorkerIdentities.clear()
    installReaderBridge()
  })

  afterEach(() => {
    structuredWorkerIdentities.clear()
    vi.restoreAllMocks()
    closeOrchestrationReader()
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('resolves a finished local connector worker even after 50 newer paired-server remote_dispatches', async () => {
    const workerSession = testOrcaSessionId('01950000-0000-7000-8000-000000000201')
    createStructuredWorker({
      creator: PARENT_SESSION,
      workerSessionId: workerSession,
      worktreeId: 'wt-local-worker-1',
      connector: true,
      finish: true
    })
    insertRemoteDispatches(PARENT_SESSION, ORCHESTRATION_SESSION_WORKERS_LIMIT)

    const outcome = await openBotDeepLink(
      createLinkStore(),
      {
        botId: BOT_ID,
        conversation: CONVERSATION,
        sessionId: workerSession,
        itemId: 'item-42'
      },
      createRuntime()
    )

    expect(outcome).toEqual({
      kind: 'chat',
      workspaceId: 'wt-local-worker-1',
      sessionId: workerSession,
      itemId: 'item-42'
    })
  })

  it('resolves a finished local connector worker after more than 50 newer local dispatches', async () => {
    const workerSession = testOrcaSessionId('01950000-0000-7000-8000-000000000202')
    createStructuredWorker({
      creator: PARENT_SESSION,
      workerSessionId: workerSession,
      worktreeId: 'wt-local-worker-old',
      connector: true,
      finish: true
    })
    for (let i = 0; i < ORCHESTRATION_SESSION_WORKERS_LIMIT + 5; i += 1) {
      const task = db.tasks.createTask({
        runId: 'run_legacy_local',
        spec: `newer ${i}`,
        taskTitle: `newer ${i}`
      })
      const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'session', orcaSessionId: PARENT_SESSION, turnSource: 'connector' },
        maxDepth: 50,
        taskId: task.id,
        startOptions: { agent: 'codex' }
      })
      db.dispatchCompletion.failDispatch(dispatch.id, `done ${i}`, { workerProcessExited: true })
    }

    const outcome = await openBotDeepLink(
      createLinkStore(),
      {
        botId: BOT_ID,
        conversation: CONVERSATION,
        sessionId: workerSession,
        itemId: 'item-43'
      },
      createRuntime()
    )

    expect(outcome).toEqual({
      kind: 'chat',
      workspaceId: 'wt-local-worker-old',
      sessionId: workerSession,
      itemId: 'item-43'
    })
  })

  it('resolves a local chat-assignee worker started from a connector turn', async () => {
    const workerSession = testOrcaSessionId('01950000-0000-7000-8000-000000000203')
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'chat assignee task',
      taskTitle: 'chat assignee task'
    })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: PARENT_SESSION, turnSource: 'connector' },
      maxDepth: 50,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: formatOrcaSessionAddress(workerSession),
      paneKey: null,
      processIncarnation: null,
      worktreeId: 'wt-chat-assignee',
      effects: [],
      setupState: 'ready',
      hostScope: null
    })
    db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    db.dispatchCompletion.completeDispatch(dispatch.id)
    insertRemoteDispatches(PARENT_SESSION, ORCHESTRATION_SESSION_WORKERS_LIMIT)

    const outcome = await openBotDeepLink(
      createLinkStore(),
      {
        botId: BOT_ID,
        conversation: CONVERSATION,
        sessionId: workerSession,
        itemId: 'item-44'
      },
      createRuntime()
    )

    expect(outcome).toEqual({
      kind: 'chat',
      workspaceId: 'wt-chat-assignee',
      sessionId: workerSession,
      itemId: 'item-44'
    })
  })

  it('rejects non-connector, cross-parent, federated, and SSH workers and falls back to the parent chat', async () => {
    const nonConnectorSession = testOrcaSessionId('01950000-0000-7000-8000-000000000301')
    createStructuredWorker({
      creator: PARENT_SESSION,
      workerSessionId: nonConnectorSession,
      worktreeId: 'wt-non-connector',
      connector: false
    })

    const otherParentWorker = testOrcaSessionId('01950000-0000-7000-8000-000000000302')
    createStructuredWorker({
      creator: OTHER_PARENT_SESSION,
      workerSessionId: otherParentWorker,
      worktreeId: 'wt-other-parent',
      connector: true
    })

    const federatedWorker = testOrcaSessionId('01950000-0000-7000-8000-000000000303')
    const { dispatchId: fedDispatchId } = createStructuredWorker({
      creator: PARENT_SESSION,
      workerSessionId: federatedWorker,
      worktreeId: 'wt-federated',
      connector: true
    })
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (
           dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version
         ) VALUES (?, 'env-remote-1', 'Paired Mac', 'fp-1', 1)`
      )
      .run(fedDispatchId)

    const sshWorker = testOrcaSessionId('01950000-0000-7000-8000-000000000304')
    createStructuredWorker({
      creator: PARENT_SESSION,
      workerSessionId: sshWorker,
      worktreeId: 'wt-ssh',
      connector: true,
      hostScope: JSON.stringify({ kind: 'ssh', targetId: 'ssh-host-1' })
    })

    const unreadableScopeWorker = testOrcaSessionId('01950000-0000-7000-8000-000000000305')
    createStructuredWorker({
      creator: PARENT_SESSION,
      workerSessionId: unreadableScopeWorker,
      worktreeId: 'wt-bad-scope',
      connector: true,
      hostScope: 'not-valid-scope'
    })

    const forgedPaneWorker = testOrcaSessionId('01950000-0000-7000-8000-000000000306')
    createStructuredWorker({
      creator: PARENT_SESSION,
      workerSessionId: forgedPaneWorker,
      worktreeId: 'wt-forged-pane',
      connector: true,
      paneKey: `chat:${forgedPaneWorker}`
    })

    for (const target of [
      nonConnectorSession,
      otherParentWorker,
      federatedWorker,
      sshWorker,
      unreadableScopeWorker,
      forgedPaneWorker
    ]) {
      const outcome = await openBotDeepLink(
        createLinkStore(),
        {
          botId: BOT_ID,
          conversation: CONVERSATION,
          sessionId: target,
          itemId: 'item-should-drop'
        },
        createRuntime()
      )
      expect(outcome).toEqual({
        kind: 'chat',
        workspaceId: PARENT_WORKTREE,
        sessionId: PARENT_SESSION
      })
    }
  })

  it('resolves a connector structured worker after custody hands on to a non-connector follow-up', async () => {
    const workerSession = testOrcaSessionId('01950000-0000-7000-8000-000000000401')
    const { dispatchId: firstDispatchId, handle } = createStructuredWorker({
      creator: PARENT_SESSION,
      workerSessionId: workerSession,
      worktreeId: 'wt-handed-worker',
      connector: true,
      finish: true
    })
    const followUpTask = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: 'follow-up',
      taskTitle: 'follow-up'
    })
    const { dispatch: followUp } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: PARENT_SESSION },
      maxDepth: 50,
      taskId: followUpTask.id,
      followUpOf: firstDispatchId,
      startOptions: { agent: 'codex' }
    })
    const owned = db.workerTerminals.getWorkerTerminalResourceByOwner(firstDispatchId)!
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: followUp.id,
      handle,
      paneKey: owned.pane_key,
      processIncarnation: owned.process_incarnation,
      worktreeId: 'wt-handed-worker',
      effects: [],
      setupState: 'ready',
      hostScope: owned.host_scope,
      terminalOwnership: 'external'
    })
    db.workerDispatches.markWorkerDispatchReady(followUp.id)
    db.dispatchCompletion.completeDispatch(followUp.id)
    insertRemoteDispatches(PARENT_SESSION, ORCHESTRATION_SESSION_WORKERS_LIMIT)

    const outcome = await openBotDeepLink(
      createLinkStore(),
      {
        botId: BOT_ID,
        conversation: CONVERSATION,
        sessionId: workerSession,
        itemId: 'item-45'
      },
      createRuntime()
    )

    expect(outcome).toEqual({
      kind: 'chat',
      workspaceId: 'wt-handed-worker',
      sessionId: workerSession,
      itemId: 'item-45'
    })
  })

  it('uses indexes with no table or parent-history scans before and after ANALYZE', () => {
    const workerSession = testOrcaSessionId('01950000-0000-7000-8000-000000000501')
    const { handle } = createStructuredWorker({
      creator: PARENT_SESSION,
      workerSessionId: workerSession,
      worktreeId: 'wt-plan-check',
      connector: true,
      finish: true
    })
    const assertIndexedPlan = (structuredHandle: string | null) => {
      const plan = db.db
        .prepare(`EXPLAIN QUERY PLAN ${LOCAL_CONNECTOR_WORKER_CANDIDATES_SQL}`)
        .all(
          PARENT_SESSION,
          workerSession,
          formatOrcaSessionAddress(workerSession),
          structuredWorkerProcessIncarnation(workerSession),
          structuredHandle
        )
        .map((row) =>
          typeof row === 'object' && row !== null && 'detail' in row ? String(row.detail) : ''
        )
      expect(
        plan.filter((line) =>
          /\bSCAN (?:dispatch_contexts|worker_dispatches|worker_terminal_resources|federated_dispatches|d|w|r|f)\b/.test(
            line
          )
        )
      ).toEqual([])
      expect(plan.some((line) => line.includes('idx_dispatch_creator_orca_session_id'))).toBe(false)
      expect(plan.some((line) => line.includes('BLOOM FILTER'))).toBe(false)
    }

    assertIndexedPlan(null)
    assertIndexedPlan(handle)
    for (let i = 0; i < 60; i += 1) {
      createStructuredWorker({
        creator: PARENT_SESSION,
        workerSessionId: testOrcaSessionId(
          `01950000-0000-7000-8000-000000001${String(i).padStart(3, '0')}`
        ),
        worktreeId: `wt-other-${i}`,
        connector: true,
        finish: true
      })
    }
    db.db.exec('ANALYZE')
    assertIndexedPlan(null)
    assertIndexedPlan(handle)
  })
})
