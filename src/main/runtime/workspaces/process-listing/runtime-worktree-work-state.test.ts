import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import { resolveWorktreeWorkState } from '#shared/worktree/row-display/worktree-work-state'
import { BotItemsStore } from '../../../bots/items/bot-items-store'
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
    lastAssistantMessage: 'Finished and verified.',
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

  it('distinguishes worker_done completed worktrees from parked/waiting/working ones via orchestration DB and keeps legacy status intact', () => {
    const wtDone = makeSummary({
      worktreeId: 'repo-1::/ws/wt-done',
      path: '/ws/wt-done',
      linkedPR: { number: 101, state: 'merged', title: 'Merged PR' }
    })
    const wtOpenPr = makeSummary({
      worktreeId: 'repo-1::/ws/wt-open-pr',
      path: '/ws/wt-open-pr',
      linkedPR: { number: 102, state: 'open', title: 'Waiting on CI' }
    })
    const wtRunning = makeSummary({ worktreeId: 'repo-1::/ws/wt-running', path: '/ws/wt-running' })
    const wtFailed = makeSummary({ worktreeId: 'repo-1::/ws/wt-failed', path: '/ws/wt-failed' })
    const wtParkedIdle = makeSummary({
      worktreeId: 'repo-1::/ws/wt-parked',
      path: '/ws/wt-parked',
      agents: [makeAgentRow({ state: 'done' })]
    })

    seedWorkerDispatch(wtDone.worktreeId, 'completed')
    seedWorkerDispatch(wtOpenPr.worktreeId, 'completed')
    seedWorkerDispatch(wtRunning.worktreeId, 'completed')
    seedWorkerDispatch(wtRunning.worktreeId, 'dispatched')
    seedWorkerDispatch(wtFailed.worktreeId, 'failed')

    const rows = [wtDone, wtOpenPr, wtRunning, wtFailed, wtParkedIdle]
    const dispatchRead = readWorktreeDispatchStates(
      db,
      rows.map((r) => ({
        key: runtimeWorktreePsRowKey(r),
        worktreeId: r.worktreeId,
        hostId: r.hostId
      }))
    )
    expect(dispatchRead.unavailable).toBe(false)
    applyRuntimeWorktreeWorkStates({
      summaries: rows,
      dispatchStatesByKey: dispatchRead.statesByKey
    })

    // Existing `status` enum values remain backwards-compatible.
    expect(wtDone).toMatchObject({
      status: 'active',
      workState: 'completed',
      completionReason: 'worker_done'
    })
    expect(wtOpenPr.workState).toBe('parked')
    expect(wtOpenPr.completionReason).toBeUndefined()
    expect(wtRunning.workState).toBe('working')
    expect(wtFailed.workState).toBe('parked')
    expect(wtParkedIdle.workState).toBe('parked')
    expect(wtParkedIdle.completionReason).toBeUndefined()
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

  it('resolves completed via linked Done bot items and holds back while an open linked item exists', () => {
    const donePath = '/Users/dev/workspaces/orca/wt-item-done'
    const openPath = '/Users/dev/workspaces/orca/wt-item-open'
    const mainPath = '/Users/dev/repos/orca'

    addFileItem('Done item', `file://${donePath}/`, true)
    const openUid = addFileItem('Still open item', openPath)
    itemsStore.set(openUid, { status: 'waiting', note: 'Waiting on review' }, BOT)

    const wtItemDone = makeSummary({
      worktreeId: `repo-1::${donePath}`,
      path: donePath,
      status: 'inactive',
      sidebarStatus: 'inactive'
    })
    const wtItemOpen = makeSummary({
      worktreeId: `repo-1::${openPath}`,
      path: openPath,
      status: 'active',
      sidebarStatus: 'done'
    })
    const wtMain = makeSummary({
      worktreeId: `repo-1::${mainPath}`,
      path: mainPath,
      isMainWorktree: true,
      status: 'active',
      sidebarStatus: 'done'
    })

    // Even if a worker completed on `wtItemOpen`, its open linked bot item keeps it parked.
    seedWorkerDispatch(wtItemOpen.worktreeId, 'completed')
    seedWorkerDispatch(wtMain.worktreeId, 'completed')

    const rows = [wtItemDone, wtItemOpen, wtMain]
    const dispatchRead = readWorktreeDispatchStates(
      db,
      rows.map((r) => ({
        key: runtimeWorktreePsRowKey(r),
        worktreeId: r.worktreeId,
        hostId: r.hostId
      }))
    )
    const itemStates = itemsStore.worktreeItemStates(
      rows.map((r) => {
        const key = runtimeWorktreePsRowKey(r)
        return {
          key,
          id: r.worktreeId,
          hostId: r.hostId,
          path: r.path,
          dispatchIds: dispatchRead.statesByKey.get(key)?.dispatchIds
        }
      })
    )

    applyRuntimeWorktreeWorkStates({
      summaries: rows,
      dispatchStatesByKey: dispatchRead.statesByKey,
      itemStatesByKey: itemStates
    })

    expect(wtItemDone.workState).toBe('completed')
    expect(wtItemDone.completionReason).toBe('linked_item_done')

    expect(wtItemOpen.workState).toBe('parked')
    expect(wtItemOpen.completionReason).toBeUndefined()

    // Main repo checkout is never marked completed.
    expect(wtMain.workState).toBe('parked')
    expect(wtMain.completionReason).toBeUndefined()
  })

  it('propagates orchestration dispatchStatus onto agent rows and derives completed workState', () => {
    const summary = makeSummary({
      worktreeId: 'repo-1::/ws/wt-agent',
      path: '/ws/wt-agent',
      status: 'active'
    })
    const summaries = new Map([[`local::${summary.worktreeId}`, summary]])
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
      summaries,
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

    expect(summary.agents[0]?.state).toBe('done')
    expect(summary.agents[0]?.dispatchStatus).toBe('completed')

    applyRuntimeWorktreeWorkStates({ summaries: [summary], now: FIXED_NOW })
    expect(summary.status).toBe('active')
    expect(summary.workState).toBe('completed')
    expect(summary.completionReason).toBe('worker_done')
  })

  it('keeps permission/waiting and folder/bot-home workspaces out of completed state', () => {
    expect(
      resolveWorktreeWorkState({
        status: 'permission',
        latestDispatchStatus: 'completed'
      })
    ).toEqual({ workState: 'waiting' })

    expect(
      resolveWorktreeWorkState({
        workspaceKind: 'folder-workspace',
        worktreeId: 'folder:f-1',
        latestDispatchStatus: 'completed'
      })
    ).toEqual({ workState: 'parked' })

    expect(
      resolveWorktreeWorkState({
        botHome: true,
        latestDispatchStatus: 'completed'
      })
    ).toEqual({ workState: 'parked' })
  })

  it('isolates cross-host twins, catches NULL worktree_id retries, handles federated attachments, enforces createdAt boundaries, and fails closed on DB errors', async () => {
    // M1: Same repo::path on local vs ssh:box-1 never bleed dispatches or Done items across hosts.
    const twinPath = '/srv/shared/wt-twin'
    const twinId = `repo-1::${twinPath}`
    const localTwin = makeSummary({ worktreeId: twinId, path: twinPath, hostId: 'local' })
    const sshTwin = makeSummary({ worktreeId: twinId, path: twinPath, hostId: 'ssh:box-1' })
    seedWorkerDispatch(twinId, 'completed', {
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' })
    })
    addFileItem('Local done', twinPath, true)

    // M3: Pending retry with NULL worktree_id and start_options.resolvedWorktreeId vetoes prior completion.
    const wtRetry = makeSummary({ worktreeId: 'repo-1::/ws/wt-retry', path: '/ws/wt-retry' })
    seedWorkerDispatch(wtRetry.worktreeId, 'completed', {
      timestampIso: '2026-01-01T00:01:00.000Z'
    })
    seedWorkerDispatch(null, 'dispatched', {
      resolvedWorktreeId: wtRetry.worktreeId,
      timestampIso: '2026-01-01T00:02:00.000Z'
    })

    // M4: Worker-host remote_dispatch_attachments complete when succeeded, veto when active, and exclude home-side federated rows.
    const wtFedDone = makeSummary({
      worktreeId: 'repo-1::/ws/wt-fed-done',
      path: '/ws/wt-fed-done'
    })
    const wtFedLive = makeSummary({
      worktreeId: 'repo-1::/ws/wt-fed-live',
      path: '/ws/wt-fed-live'
    })
    const wtHomeFed = makeSummary({
      worktreeId: 'repo-1::/ws/wt-home-fed',
      path: '/ws/wt-home-fed'
    })
    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments
           (home_run_id, dispatch_id, task_id, home_peer_fingerprint, runtime_epoch, state, stage, worktree_id, created_at, updated_at)
         VALUES ('run_1', 'ctx_fed_1', 'task_1', 'fp_1', 'ep_1', 'succeeded', 'released', ?, '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:10.000Z'),
                ('run_1', 'ctx_fed_2', 'task_2', 'fp_1', 'ep_1', 'succeeded', 'released', ?, '2026-01-01T00:01:00.000Z', '2026-01-01T00:01:10.000Z'),
                ('run_1', 'ctx_fed_3', 'task_3', 'fp_1', 'ep_1', 'ready', 'running', ?, '2026-01-01T00:02:00.000Z', '2026-01-01T00:02:10.000Z')`
      )
      .run(wtFedDone.worktreeId, wtFedLive.worktreeId, wtFedLive.worktreeId)
    const homeFedDispatch = seedWorkerDispatch(wtHomeFed.worktreeId, 'completed')
    db.db
      .prepare(
        `INSERT INTO federated_dispatches (dispatch_id, environment_id, environment_name, peer_fingerprint)
         VALUES (?, 'env-1', 'Remote', 'fp_1')`
      )
      .run(homeFedDispatch)

    // M5: Recreated checkout with newer createdAt ignores pre-creation completions and Done items.
    const recreatedPath = '/ws/wt-recreated'
    const wtRecreated = makeSummary({
      worktreeId: `repo-1::${recreatedPath}`,
      path: recreatedPath,
      createdAt: Date.parse('2026-01-01T00:05:00.000Z')
    })
    seedWorkerDispatch(wtRecreated.worktreeId, 'completed', {
      timestampIso: '2026-01-01T00:00:10.000Z'
    })
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-01-01T00:00:10.000Z'))
    addFileItem('Old checkout item', recreatedPath, true)
    vi.useRealTimers()

    const rows = [localTwin, sshTwin, wtRetry, wtFedDone, wtFedLive, wtHomeFed, wtRecreated]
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
    expect(evidence.unavailable).toBe(false)
    applyRuntimeWorktreeWorkStates({
      summaries: rows,
      now: FIXED_NOW,
      dispatchStatesByKey: evidence.dispatchStatesByKey,
      itemStatesByKey: evidence.itemStatesByKey,
      evidenceUnavailable: evidence.unavailable
    })

    expect(localTwin.workState).toBe('completed')
    expect(sshTwin.workState).toBe('parked')
    expect(wtRetry.workState).toBe('working')
    expect(wtFedDone.workState).toBe('completed')
    expect(wtFedDone.completionReason).toBe('worker_done')
    expect(wtFedLive.workState).toBe('working')
    expect(wtHomeFed.workState).toBe('parked')
    expect(wtRecreated.workState).toBe('parked')

    // M6: DB open/query failures fail closed (withholding completed) rather than treating errors as empty.
    const failedItemsEvidence = await readWorktreeLifecycleEvidence({
      candidates: [candidates[0]!],
      readDispatchStates: (targets) => readWorktreeDispatchStates(db, targets),
      existingBotItemsStore: async () => {
        throw new Error('SQLITE_CORRUPT')
      }
    })
    expect(failedItemsEvidence.unavailable).toBe(true)
    expect(buildWorktreeDurableLifecycleSnapshot([candidates[0]!], failedItemsEvidence)).toEqual({
      entries: {},
      unavailable: true
    })
    const copyLocalTwin = makeSummary({ worktreeId: twinId, path: twinPath, hostId: 'local' })
    applyRuntimeWorktreeWorkStates({
      summaries: [copyLocalTwin],
      now: FIXED_NOW,
      dispatchStatesByKey: failedItemsEvidence.dispatchStatesByKey,
      itemStatesByKey: failedItemsEvidence.itemStatesByKey,
      evidenceUnavailable: failedItemsEvidence.unavailable
    })
    expect(copyLocalTwin.workState).toBe('parked')

    const failedDbEvidence = await readWorktreeLifecycleEvidence({
      candidates: [candidates[0]!],
      readDispatchStates: () => {
        throw new Error('SQLITE_CANTOPEN')
      },
      existingBotItemsStore: async () => itemsStore
    })
    expect(failedDbEvidence.unavailable).toBe(true)
  })
})
