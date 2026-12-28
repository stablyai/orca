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
    expect(
      resolveWorktreeWorkState({
        worktreeId: 'repo-folder::/ws/folder-proj::workspace:11111111-1111-4111-8111-111111111111',
        isMainWorktree: false,
        latestDispatchStatus: 'completed'
      })
    ).toEqual({ workState: 'parked' })
    expect(resolveWorktreeWorkState({ botHome: true, latestDispatchStatus: 'completed' })).toEqual({
      workState: 'parked'
    })
  })

  it('isolates cross-host twins, fences bot-item link attachment time across checkout replacements, and fails closed on DB errors', async () => {
    const localTwin = wt('/srv/shared/wt-twin', { hostId: 'local' })
    const sshTwin = wt('/srv/shared/wt-twin', { hostId: 'ssh:box-1' })
    seedWorkerDispatch(localTwin.worktreeId, 'completed', {
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' })
    })
    addFileItem('Local done', localTwin.path, true)

    // R2-M4: Prior checkout A links (attached at T1) must neither complete B (even when closed at T3 > T2) nor veto B's own completion.
    const t2 = Date.parse('2026-01-01T00:05:00.000Z')
    const wtRecreated = wt('/ws/wt-recreated', { createdAt: t2 })
    const wtRecreatedOwnDone = wt('/ws/wt-recreated-own-done', { createdAt: t2 })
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
      wtRecreated,
      wtRecreatedOwnDone
    ])
    expect(evidence.unavailable).toBe(false)
    expect(localTwin.workState).toBe('completed')
    expect(sshTwin.workState).toBe('parked')
    expect(wtRecreated.workState).toBe('parked')
    expect(wtRecreatedOwnDone.workState).toBe('completed')

    // M6: DB open/query errors fail closed (withholding completed) rather than treating errors as empty.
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

    const failedDispatch = await readWorktreeLifecycleEvidence({
      candidates: [candidates[0]!],
      readDispatchStates: async () => {
        throw new Error('EACCES')
      },
      existingBotItemsStore: async () => itemsStore
    })
    expect(failedDispatch.unavailable).toBe(true)

    // Single-row queries see all registered host checkouts so a literal `%20` twin still blocks legacy fallback onto `My Tree`.
    const wslSpace = wt('\\\\wsl.localhost\\Ubuntu\\home\\dev\\My Tree')
    const wslLiteralPct = wt('\\\\wsl.localhost\\Ubuntu\\home\\dev\\My%20Tree')
    const legacyDoneUid = addFileItem(
      'Legacy WSL %20',
      '//wsl.localhost/Ubuntu/home/dev/My%20Tree',
      false
    )
    itemsStore.close(legacyDoneUid, 'done', 'Done', BOT)
    const singleRowEvidence = await readWorktreeLifecycleEvidence({
      candidates: [
        {
          key: `local::${wslSpace.worktreeId}`,
          worktreeId: wslSpace.worktreeId,
          hostId: 'local',
          path: wslSpace.path
        }
      ],
      allRegisteredWorktrees: [
        { hostId: 'local', path: wslSpace.path },
        { hostId: 'local', path: wslLiteralPct.path }
      ],
      readDispatchStates: (targets) => readWorktreeDispatchStates(db, targets),
      existingBotItemsStore: async () => itemsStore
    })
    expect(singleRowEvidence.itemStatesByKey[`local::${wslSpace.worktreeId}`]).toBeUndefined()
  })
})
