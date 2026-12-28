import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '#shared/worktree/catalog/runtime-worktree-contracts'
import { resolveWorktreeWorkState } from '#shared/worktree/row-display/worktree-work-state'
import { BotItemsStore } from '../../../bots/items/bot-items-store'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { attachRuntimeWorktreeAgentRows } from './runtime-worktree-agent-rows'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'
import {
  applyRuntimeWorktreeWorkStates,
  readWorktreeDispatchStates
} from './runtime-worktree-work-state'

const BOT = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const

function makeSummary(overrides: Partial<RuntimeWorktreePsSummary> = {}): RuntimeWorktreePsSummary {
  const path = overrides.path ?? '/Users/dev/workspaces/orca/wt-1'
  const worktreeId = overrides.worktreeId ?? `repo-1::${path}`
  return {
    workspaceKind: 'git',
    worktreeId,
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
  const now = Date.now()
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
    stateStartedAt: now - 5_000,
    updatedAt: now - 1_000,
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
    itemsStore.dispose()
    db.close()
  })

  function seedWorkerDispatch(
    worktreeId: string,
    outcome: 'dispatched' | 'completed' | 'failed'
  ): string {
    const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: `Task for ${worktreeId}` })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.db
      .prepare('UPDATE worker_dispatches SET worktree_id = ? WHERE dispatch_id = ?')
      .run(worktreeId, dispatch.id)
    if (outcome === 'completed') {
      db.dispatchCompletion.completeDispatch(dispatch.id)
    } else if (outcome === 'failed') {
      db.dispatchCompletion.failDispatch(dispatch.id, 'Exited', { workerProcessExited: true })
    }
    return dispatch.id
  }

  it('distinguishes worker_done completed worktrees from parked/waiting/working ones via orchestration DB and keeps legacy status intact', () => {
    const wtDone = makeSummary({
      worktreeId: 'repo-1::/ws/wt-done',
      path: '/ws/wt-done',
      status: 'active',
      sidebarStatus: 'done',
      linkedPR: { number: 101, state: 'merged', title: 'Merged PR' }
    })
    const wtOpenPr = makeSummary({
      worktreeId: 'repo-1::/ws/wt-open-pr',
      path: '/ws/wt-open-pr',
      status: 'active',
      sidebarStatus: 'done',
      linkedPR: { number: 102, state: 'open', title: 'Waiting on CI' }
    })
    const wtRunning = makeSummary({
      worktreeId: 'repo-1::/ws/wt-running',
      path: '/ws/wt-running',
      status: 'active',
      sidebarStatus: 'done'
    })
    const wtFailed = makeSummary({
      worktreeId: 'repo-1::/ws/wt-failed',
      path: '/ws/wt-failed',
      status: 'active',
      sidebarStatus: 'done'
    })
    const wtParkedIdle = makeSummary({
      worktreeId: 'repo-1::/ws/wt-parked',
      path: '/ws/wt-parked',
      status: 'active',
      sidebarStatus: 'done',
      agents: [makeAgentRow({ state: 'done' })]
    })

    seedWorkerDispatch(wtDone.worktreeId, 'completed')
    seedWorkerDispatch(wtOpenPr.worktreeId, 'completed')
    seedWorkerDispatch(wtRunning.worktreeId, 'completed')
    seedWorkerDispatch(wtRunning.worktreeId, 'dispatched')
    seedWorkerDispatch(wtFailed.worktreeId, 'failed')

    const rows = [wtDone, wtOpenPr, wtRunning, wtFailed, wtParkedIdle]
    const dispatchStates = readWorktreeDispatchStates(
      db,
      rows.map((r) => r.worktreeId)
    )
    applyRuntimeWorktreeWorkStates({
      summaries: rows,
      dispatchStatesByWorktreeId: dispatchStates
    })

    // Existing `status` enum values remain backwards-compatible.
    expect(wtDone.status).toBe('active')
    expect(wtDone.workState).toBe('completed')
    expect(wtDone.completionReason).toBe('worker_done')

    // Open PR keeps a worktree parked on CI/review even after worker_done.
    expect(wtOpenPr.workState).toBe('parked')
    expect(wtOpenPr.completionReason).toBeUndefined()

    // Newer unsettled dispatch overrides an earlier completed dispatch.
    expect(wtRunning.workState).toBe('working')
    expect(wtRunning.completionReason).toBeUndefined()

    // Failed worker never reports completed.
    expect(wtFailed.workState).toBe('parked')
    expect(wtFailed.completionReason).toBeUndefined()

    // Plain idle agent without worker_done or Done item stays parked.
    expect(wtParkedIdle.workState).toBe('parked')
    expect(wtParkedIdle.completionReason).toBeUndefined()
  })

  it('resolves completed via linked Done bot items and holds back while an open linked item exists', () => {
    const donePath = '/Users/dev/workspaces/orca/wt-item-done'
    const openPath = '/Users/dev/workspaces/orca/wt-item-open'
    const mainPath = '/Users/dev/repos/orca'

    const { uid: doneUid } = itemsStore.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Done item',
        status: 'working',
        links: [{ kind: 'file', ref: `file://${donePath}/` }]
      },
      BOT
    )
    itemsStore.close(doneUid, 'done', 'Shipped', BOT)

    const { uid: openUid } = itemsStore.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Still open item',
        status: 'working',
        links: [{ kind: 'file', ref: openPath }]
      },
      BOT
    )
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
    const dispatchStates = readWorktreeDispatchStates(
      db,
      rows.map((r) => r.worktreeId)
    )
    const itemStates = itemsStore.worktreeItemStates(
      rows.map((r) => ({
        id: r.worktreeId,
        path: r.path,
        dispatchIds: dispatchStates.get(r.worktreeId)?.dispatchIds
      }))
    )

    applyRuntimeWorktreeWorkStates({
      summaries: rows,
      dispatchStatesByWorktreeId: dispatchStates,
      itemStatesByWorktreeId: itemStates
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
    const now = Date.now()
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
      stateStartedAt: now - 10_000,
      updatedAt: now - 2_000,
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

    applyRuntimeWorktreeWorkStates({ summaries: [summary], now })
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
})
