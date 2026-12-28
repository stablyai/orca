import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import { resolveWorktreeWorkState } from '#shared/worktree/row-display/worktree-work-state'
import { BotItemsStore } from '../../../bots/items/bot-items-store'
import { OrchestrationDatabase } from '../../orchestration/db/orchestration-database'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { readWorktreeDispatchStates } from '../../orchestration/db/worker-dispatch/worktree-dispatch-work-states-read'
import { attachRuntimeWorktreeAgentRows } from './runtime-worktree-agent-rows'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'
import {
  applyRuntimeWorktreeWorkStates,
  buildWorktreeDurableLifecycleSnapshot,
  readWorktreeLifecycleEvidence
} from './runtime-worktree-work-state'
import { runtimeWorktreePsRowKey } from './runtime-worktree-summary-paths'

const BOT = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
const FIXED_NOW = Date.parse('2026-01-01T12:00:00.000Z')

function makeSummary(overrides: Partial<RuntimeWorktreePsSummary> = {}): RuntimeWorktreePsSummary {
  const path = overrides.path ?? '/Users/dev/workspaces/orca/wt-1'
  return {
    workspaceKind: 'git',
    worktreeId: overrides.worktreeId ?? `repo-1::${path}`,
    repoId: 'repo-1',
    hostId: 'local',
    repo: 'orca',
    path,
    branch: 'feat/wt-1',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'wt-1',
    workspaceStatus: 'in_progress',
    sortOrder: 0,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unverifiableTerminalCount: 0,
    lastOutputAt: null,
    preview: '',
    status: 'active',
    sidebarStatus: 'done',
    agents: [],
    ...overrides
  }
}

function makeAgentRow(overrides: Partial<RuntimeWorktreeAgentRow> = {}): RuntimeWorktreeAgentRow {
  return {
    paneKey: 'tab-1:leaf-1',
    address: 'term_1',
    parentPaneKey: null,
    state: 'done',
    agentType: 'codex',
    prompt: 'Implement guard',
    taskTitle: 'Implement guard',
    displayName: 'Worker 1',
    lastAssistantMessage: 'Finished.',
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: FIXED_NOW - 5_000,
    updatedAt: FIXED_NOW - 1_000,
    ...overrides
  }
}

describe('runtime worktree workState projection and CLI formatting', () => {
  let db: OrchestrationDb
  let itemsStore: BotItemsStore

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    itemsStore = BotItemsStore.open(':memory:')
  })

  afterEach(() => {
    vi.useRealTimers()
    itemsStore.dispose()
    db.close()
  })

  function seedWorkerDispatch(
    worktreeId: string | null,
    outcome: 'dispatched' | 'completed' | 'failed',
    options: {
      resolvedWorktreeId?: string
      hostScope?: string | null
      timestampIso?: string
    } = {}
  ): string {
    const task = db.tasks.createTask({
      runId: 'run_legacy_local',
      spec: `Task for ${worktreeId ?? options.resolvedWorktreeId ?? 'unknown'}`
    })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: {
        agent: 'codex',
        ...(options.resolvedWorktreeId ? { resolvedWorktreeId: options.resolvedWorktreeId } : {})
      }
    })
    if (worktreeId !== null) {
      db.db
        .prepare('UPDATE worker_dispatches SET worktree_id = ? WHERE dispatch_id = ?')
        .run(worktreeId, dispatch.id)
    }
    if (options.hostScope !== undefined) {
      db.db
        .prepare('UPDATE dispatch_contexts SET host_scope = ? WHERE id = ?')
        .run(options.hostScope, dispatch.id)
    }
    if (outcome === 'completed') {
      db.dispatchCompletion.completeDispatch(dispatch.id)
    } else if (outcome === 'failed') {
      db.dispatchCompletion.failDispatch(dispatch.id, 'Exited', { workerProcessExited: true })
    }
    if (options.timestampIso) {
      db.db
        .prepare(
          'UPDATE worker_dispatches SET created_at = ?, updated_at = ? WHERE dispatch_id = ?'
        )
        .run(options.timestampIso, options.timestampIso, dispatch.id)
      db.db
        .prepare('UPDATE dispatch_contexts SET created_at = ?, completed_at = ? WHERE id = ?')
        .run(
          options.timestampIso,
          outcome === 'dispatched' ? null : options.timestampIso,
          dispatch.id
        )
    }
    return dispatch.id
  }

  const wt = (path: string, overrides: Partial<RuntimeWorktreePsSummary> = {}) =>
    makeSummary({ worktreeId: `repo-1::${path}`, path, ...overrides })

  async function applyEvidence(rows: RuntimeWorktreePsSummary[]) {
    const candidates = rows.map((r) => ({
      key: runtimeWorktreePsRowKey(r),
      worktreeId: r.worktreeId,
      hostId: r.hostId,
      path: r.path,
      createdAt: r.createdAt
    }))
    const evidence = await readWorktreeLifecycleEvidence({
      candidates,
      readDispatchStates: (targets) => readWorktreeDispatchStates(db, targets),
      existingBotItemsStore: async () => itemsStore
    })
    applyRuntimeWorktreeWorkStates({
      summaries: rows,
      now: FIXED_NOW,
      dispatchStatesByKey: evidence.dispatchStatesByKey,
      itemStatesByKey: evidence.itemStatesByKey,
      evidenceUnavailable: evidence.unavailable
    })
    return { candidates, evidence }
  }

  it('distinguishes worker_done completed worktrees from parked/waiting/working ones via orchestration DB and keeps legacy status intact', async () => {
    const wtDone = wt('/ws/wt-done', {
      linkedPR: { number: 101, state: 'merged', title: 'Merged' }
    })
    const wtOpenPr = wt('/ws/wt-open-pr', { linkedPR: { number: 102, state: 'open', title: 'CI' } })
    const wtRunning = wt('/ws/wt-running')
    const wtFailed = wt('/ws/wt-failed')
    const wtParkedIdle = wt('/ws/wt-parked', { agents: [makeAgentRow({ state: 'done' })] })

    seedWorkerDispatch(wtDone.worktreeId, 'completed')
    seedWorkerDispatch(wtOpenPr.worktreeId, 'completed')
    seedWorkerDispatch(wtRunning.worktreeId, 'completed')
    seedWorkerDispatch(wtRunning.worktreeId, 'dispatched')
    seedWorkerDispatch(wtFailed.worktreeId, 'failed')

    const { evidence } = await applyEvidence([wtDone, wtOpenPr, wtRunning, wtFailed, wtParkedIdle])
    expect(evidence.unavailable).toBe(false)
    expect(wtDone).toMatchObject({
      status: 'active',
      workState: 'completed',
      completionReason: 'worker_done'
    })
    expect(wtOpenPr.workState).toBe('parked')
    expect(wtRunning.workState).toBe('working')
    expect(wtFailed.workState).toBe('parked')
    expect(wtParkedIdle.workState).toBe('parked')
  })

  function addFileItem(title: string, ref: string, closeDone = false): string {
    const { uid } = itemsStore.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: 'Home Chat' },
        title,
        status: 'working',
        links: [{ kind: 'file', ref }]
      },
      BOT
    )
    if (closeDone) {
      itemsStore.close(uid, 'done', `${title} shipped`, BOT)
    }
    return uid
  }

  it('resolves completed via linked Done bot items and holds back while an open linked item exists', async () => {
    const donePath = '/Users/dev/workspaces/orca/wt-item-done'
    const openPath = '/Users/dev/workspaces/orca/wt-item-open'
    const mainPath = '/Users/dev/repos/orca'

    addFileItem('Done item', `file://${donePath}/`, true)
    const openUid = addFileItem('Still open item', openPath)
    itemsStore.set(openUid, { status: 'waiting', note: 'Waiting on review' }, BOT)

    const wtItemDone = wt(donePath, { status: 'inactive', sidebarStatus: 'inactive' })
    const wtItemOpen = wt(openPath)
    const wtMain = wt(mainPath, { isMainWorktree: true })
    seedWorkerDispatch(wtItemOpen.worktreeId, 'completed')
    seedWorkerDispatch(wtMain.worktreeId, 'completed')

    await applyEvidence([wtItemDone, wtItemOpen, wtMain])
    expect(wtItemDone).toMatchObject({
      workState: 'completed',
      completionReason: 'linked_item_done'
    })
    expect(wtItemOpen.workState).toBe('parked')
    expect(wtMain.workState).toBe('parked')
  })

  it('propagates orchestration dispatchStatus onto agent rows and derives completed workState', () => {
    const summary = wt('/ws/wt-agent')
    const source: RuntimeWorktreeAgentSource = {
      paneKey: 'tab-1:leaf-1',
      worktreeId: summary.worktreeId,
      tabId: 'tab-1',
      ptyId: 'pty-1',
      connectionId: null,
      terminalHandle: 'term_1',
      state: 'done',
      agentType: 'codex',
      prompt: 'Fix issue',
      lastAssistantMessage: 'All checks passed.',
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: FIXED_NOW - 10_000,
      updatedAt: FIXED_NOW - 2_000,
      hasLivePty: true
    }

    attachRuntimeWorktreeAgentRows({
      summaries: new Map([[`local::${summary.worktreeId}`, summary]]),
      rowSources: new Map([[source.paneKey, source]]),
      terminalTitleEvidenceByRow: new Map(),
      orchestrationByPaneKey: {
        [source.paneKey]: {
          taskTitle: 'Fix issue',
          displayName: 'Worker',
          dispatchStatus: 'completed'
        }
      },
      getSummary: () => summary
    })

    expect(summary.agents[0]).toMatchObject({ state: 'done', dispatchStatus: 'completed' })
    applyRuntimeWorktreeWorkStates({ summaries: [summary], now: FIXED_NOW })
    expect(summary).toMatchObject({
      status: 'active',
      workState: 'completed',
      completionReason: 'worker_done'
    })
  })

  it('keeps permission/waiting and folder/bot-home workspaces out of completed state', () => {
    expect(
      resolveWorktreeWorkState({ status: 'permission', latestDispatchStatus: 'completed' })
    ).toEqual({
      workState: 'waiting'
    })
    expect(
      resolveWorktreeWorkState({
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:f-1',
        latestDispatchStatus: 'completed'
      })
    ).toEqual({ workState: 'parked' })
    expect(resolveWorktreeWorkState({ botHome: true, latestDispatchStatus: 'completed' })).toEqual({
      workState: 'parked'
    })
  })

  it('isolates hosts, catches NULL worktree_id retries, fences immutable settlement/link times, handles federated attachments, and fails closed on DB errors', async () => {
    const localTwin = wt('/srv/shared/wt-twin', { hostId: 'local' })
    const sshTwin = wt('/srv/shared/wt-twin', { hostId: 'ssh:box-1' })
    seedWorkerDispatch(localTwin.worktreeId, 'completed', {
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' })
    })
    addFileItem('Local done', localTwin.path, true)

    const wtRetry = wt('/ws/wt-retry')
    seedWorkerDispatch(wtRetry.worktreeId, 'completed', {
      timestampIso: '2026-01-01T00:01:00.000Z'
    })
    seedWorkerDispatch(null, 'dispatched', {
      resolvedWorktreeId: wtRetry.worktreeId,
      timestampIso: '2026-01-01T00:02:00.000Z'
    })

    const wtFedDone = wt('/ws/wt-fed-done')
    const wtFedLive = wt('/ws/wt-fed-live')
    const wtFedBump = wt('/ws/wt-fed-bump')
    const wtHomeFed = wt('/ws/wt-home-fed')
    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments
           (home_run_id, dispatch_id, task_id, home_peer_fingerprint, runtime_epoch, state, stage, worktree_id, created_at, updated_at, settled_at)
         VALUES ('run_1', 'ctx_fed_1', 't1', 'fp_1', 'ep_1', 'succeeded', 'released', ?, '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:10.000Z', '2026-01-01T00:01:05.000Z'),
                ('run_1', 'ctx_fed_2', 't2', 'fp_1', 'ep_1', 'succeeded', 'released', ?, '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:10.000Z', '2026-01-01T00:01:05.000Z'),
                ('run_1', 'ctx_fed_3', 't3', 'fp_1', 'ep_1', 'ready', 'running', ?, '2026-01-01T00:02:00.000Z', '2026-01-01T00:02:10.000Z', NULL),
                ('run_1', 'ctx_fed_old', 't4', 'fp_1', 'ep_1', 'succeeded', 'released', ?, '2026-01-01T00:01:00.000Z', '2026-01-01T00:09:00.000Z', '2026-01-01T00:01:05.000Z'),
                ('run_1', 'ctx_fed_new', 't5', 'fp_1', 'ep_1', 'failed', 'released', ?, '2026-01-01T00:03:00.000Z', '2026-01-01T00:03:10.000Z', '2026-01-01T00:03:05.000Z')`
      )
      .run(
        wtFedDone.worktreeId,
        wtFedLive.worktreeId,
        wtFedLive.worktreeId,
        wtFedBump.worktreeId,
        wtFedBump.worktreeId
      )
    const homeFedDispatch = seedWorkerDispatch(wtHomeFed.worktreeId, 'completed')
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint) VALUES (?, 'env-1', 'Remote', 'fp_1')`
      )
      .run(homeFedDispatch)

    // R2-M3: Releasing an older succeeded dispatch (bumping updated_at) must not outrank a newer failure or bypass createdAt.
    const wtLocalBump = wt('/ws/wt-local-bump')
    const oldSuccessId = seedWorkerDispatch(wtLocalBump.worktreeId, 'completed', {
      timestampIso: '2026-01-01T00:01:00.000Z'
    })
    seedWorkerDispatch(wtLocalBump.worktreeId, 'failed', {
      timestampIso: '2026-01-01T00:03:00.000Z'
    })
    db.db
      .prepare('UPDATE worker_dispatches SET updated_at = ? WHERE dispatch_id = ?')
      .run('2026-01-01T00:09:00.000Z', oldSuccessId)

    // M5 + R2-M4: Recreated checkout ignores pre-creation dispatches and prior checkout A's links (even when force-closed AFTER B's creation, or left open on A).
    const recreatedAt = Date.parse('2026-01-01T00:05:00.000Z')
    const wtRecreated = wt('/ws/wt-recreated', { createdAt: recreatedAt })
    const wtRecreatedOwnDone = wt('/ws/wt-recreated-own-done', { createdAt: recreatedAt })
    const priorDoneDispatch = seedWorkerDispatch(wtRecreated.worktreeId, 'completed', {
      timestampIso: '2026-01-01T00:00:10.000Z'
    })
    db.db
      .prepare('UPDATE worker_dispatches SET updated_at = ? WHERE dispatch_id = ?')
      .run('2026-01-01T00:09:00.000Z', priorDoneDispatch)
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-01-01T00:00:10.000Z'))
    const priorLinkedUid = addFileItem('Prior A item closed later', wtRecreated.path, false)
    addFileItem('Old A open item', wtRecreatedOwnDone.path, false)
    vi.setSystemTime(Date.parse('2026-01-01T00:06:00.000Z'))
    itemsStore.close(priorLinkedUid, 'done', 'Closed with --force after B replaced A', BOT)
    addFileItem('B own done item', wtRecreatedOwnDone.path, true)
    vi.useRealTimers()

    const { candidates, evidence } = await applyEvidence([
      localTwin,
      sshTwin,
      wtRetry,
      wtFedDone,
      wtFedLive,
      wtFedBump,
      wtLocalBump,
      wtHomeFed,
      wtRecreated,
      wtRecreatedOwnDone
    ])
    expect(evidence.unavailable).toBe(false)
    expect(localTwin.workState).toBe('completed')
    expect(sshTwin.workState).toBe('parked')
    expect(wtRetry.workState).toBe('working')
    expect(wtFedDone).toMatchObject({ workState: 'completed', completionReason: 'worker_done' })
    expect(wtFedLive.workState).toBe('working')
    expect(wtFedBump.workState).toBe('parked')
    expect(wtLocalBump.workState).toBe('parked')
    expect(wtHomeFed.workState).toBe('parked')
    expect(wtRecreated.workState).toBe('parked')
    expect(wtRecreatedOwnDone.workState).toBe('completed')

    // M6 + R2-S2: DB open/query errors fail closed, and openExistingAsync distinguishes ENOENT from stat errors.
    const failedItems = await readWorktreeLifecycleEvidence({
      candidates: [candidates[0]!],
      readDispatchStates: (targets) => readWorktreeDispatchStates(db, targets),
      existingBotItemsStore: async () => {
        throw new Error('SQLITE_CORRUPT')
      }
    })
    expect(failedItems.unavailable).toBe(true)
    expect(buildWorktreeDurableLifecycleSnapshot([candidates[0]!], failedItems)).toEqual({
      entries: {},
      unavailable: true
    })
    const copyLocalTwin = wt(localTwin.path)
    applyRuntimeWorktreeWorkStates({
      summaries: [copyLocalTwin],
      now: FIXED_NOW,
      dispatchStatesByKey: failedItems.dispatchStatesByKey,
      itemStatesByKey: failedItems.itemStatesByKey,
      evidenceUnavailable: failedItems.unavailable
    })
    expect(copyLocalTwin.workState).toBe('parked')

    const tempDir = mkdtempSync(join(tmpdir(), 'orca-orch-probe-'))
    try {
      const blockingFile = join(tempDir, 'not-a-dir')
      writeFileSync(blockingFile, 'x')
      const noopHost = (path: string) => ({
        path: () => path,
        liveness: {
          isLiveHandle: () => false,
          isLivePane: () => false,
          waitedMailboxes: () => []
        },
        getItemDispatchHolds: () => ({
          writeRevision: () => 0,
          readHeldDispatches: async () => new Set<string>()
        }),
        startServices: () => {},
        stopDelivery: () => {},
        releaseForConversion: () => {}
      })
      expect(
        await new OrchestrationDatabase(noopHost(join(tempDir, 'absent.db'))).openExistingAsync()
      ).toBeNull()
      const badProbeDb = new OrchestrationDatabase(noopHost(join(blockingFile, 'orchestration.db')))
      const probeEvidence = await readWorktreeLifecycleEvidence({
        candidates: [candidates[0]!],
        readDispatchStates: async () => {
          await badProbeDb.openExistingAsync()
          return { statesByKey: new Map(), unavailable: false }
        },
        existingBotItemsStore: async () => itemsStore
      })
      expect(probeEvidence.unavailable).toBe(true)
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
