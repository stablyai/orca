import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { composeWorktreeId } from '#shared/worktree/id'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type * as BotOrchestration from './scan/workspace-cleanup-bot-orchestration'
import type {
  BotOrchestrationSnapshot,
  BotOrchestrationWorktreeEvidence
} from './scan/workspace-cleanup-bot-orchestration'

const mockState = vi.hoisted((): { snapshot: BotOrchestrationSnapshot } => ({
  snapshot: { status: 'absent' }
}))

vi.mock('./scan/workspace-cleanup-bot-orchestration', async (importOriginal) => {
  const actual = await importOriginal<typeof BotOrchestration>()
  return {
    ...actual,
    readBotOrchestrationSnapshotOffThread: async () => mockState.snapshot
  }
})

import { collectBotCleanupPreGitContext } from './workspace-cleanup-bot-evidence-collection'

function makeEvidence(
  overrides: Partial<BotOrchestrationWorktreeEvidence> = {}
): BotOrchestrationWorktreeEvidence {
  return {
    createdWorkerStartedAt: null,
    botOwnedDispatch: false,
    settled: true,
    hasActiveOrRetainedWorker: false,
    hasBotDispatch: false,
    hasPendingQuestion: false,
    hasUnreadReport: false,
    dispatchIds: [],
    hasRemoteCoordinatorDispatch: false,
    ...overrides
  }
}

function makeSummary(worktreeId: string, path: string): RuntimeWorktreePsSummary {
  return {
    worktreeId,
    repoId: 'folder-1',
    repo: 'Multi-Repo Folder',
    displayName: 'task',
    branch: 'feat/task',
    path,
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    workspaceKind: 'git',
    workspaceStatus: 'idle',
    sortOrder: 0,
    hostId: LOCAL_EXECUTION_HOST_ID,
    lastActivityAt: 1_700_000_000_000,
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
    lastOutputAt: null,
    preview: '',
    status: 'inactive',
    agents: []
  }
}

function makeFolderMeta(
  taskFolderRoot: string,
  members: { repoId: string; relativePath: string }[]
): WorktreeMeta {
  return {
    displayName: 'task',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1_700_000_000_000,
    createdAt: 1_700_000_000_000,
    hostId: LOCAL_EXECUTION_HOST_ID,
    taskFolderRoot,
    taskFolderMembers: members.map(({ repoId, relativePath }) => ({
      memberId: `m-${repoId}`,
      kind: 'git',
      displayName: relativePath,
      repoId,
      sourcePath: `/src/${relativePath}`,
      checkoutPath: `${taskFolderRoot}/${relativePath}`,
      relativePath,
      branch: 'feat/task'
    }))
  }
}

describe('collectBotCleanupPreGitContext for multi-repo folder workspaces', () => {
  it('ORs hasPendingQuestion and hasUnreadReport across all members and preserves releasedChatPanes', async () => {
    const summaryQuestionId = 'folder-1::/proj::workspace:11111111-1111-4111-8111-111111111111'
    const summaryUnreadId = 'folder-1::/proj::workspace:22222222-2222-4222-8222-222222222222'
    const rootQuestion = '/workspaces/task-q'
    const rootUnread = '/workspaces/task-u'

    const qMember1 = composeWorktreeId('repo-a', `${rootQuestion}/repo-a`)
    const qMember2 = composeWorktreeId('repo-b', `${rootQuestion}/repo-b`)
    const uMember1 = composeWorktreeId('repo-a', `${rootUnread}/repo-a`)
    const uMember2 = composeWorktreeId('repo-b', `${rootUnread}/repo-b`)

    const releasedChatPanes = new Map<string, number>([['tab-released:leaf-1', 1_700_000_123_456]])
    mockState.snapshot = {
      status: 'ok',
      byWorktreeId: new Map<string, BotOrchestrationWorktreeEvidence>([
        [qMember1, makeEvidence({ dispatchIds: ['d-1'] })],
        [qMember2, makeEvidence({ hasPendingQuestion: true, dispatchIds: ['d-2'] })],
        [uMember1, makeEvidence({ dispatchIds: ['d-3'] })],
        [uMember2, makeEvidence({ hasUnreadReport: true, dispatchIds: ['d-4'] })]
      ]),
      releasedChatPanes
    }

    const metaById: Record<string, WorktreeMeta> = {
      [summaryQuestionId]: makeFolderMeta(rootQuestion, [
        { repoId: 'repo-a', relativePath: 'repo-a' },
        { repoId: 'repo-b', relativePath: 'repo-b' }
      ]),
      [summaryUnreadId]: makeFolderMeta(rootUnread, [
        { repoId: 'repo-a', relativePath: 'repo-a' },
        { repoId: 'repo-b', relativePath: 'repo-b' }
      ])
    }
    const store = partialRuntimeStore({
      getBots: () => [],
      listAutomations: () => [],
      getWorktreeMetaForHost: (id) => metaById[id],
      getWorktreeMeta: (id) => metaById[id]
    })
    const runtime = new OrcaRuntimeService(store)

    const preGit = await collectBotCleanupPreGitContext({
      store,
      runtime,
      summaries: [
        makeSummary(summaryQuestionId, rootQuestion),
        makeSummary(summaryUnreadId, rootUnread)
      ],
      anyRuleEnabled: true,
      readAutomationIndex: () => ({
        status: 'ok',
        automationsById: new Map(),
        getRun: () => undefined,
        readRun: () => ({ status: 'ok', run: undefined }),
        recurringTargetWorktreeIds: new Set(),
        recurringBotTargetWorktreeIds: new Set()
      })
    })

    expect(preGit.orchestrationSnapshot.status).toBe('ok')
    if (preGit.orchestrationSnapshot.status !== 'ok') {
      throw new Error('expected ok snapshot')
    }
    expect(preGit.orchestrationSnapshot.byWorktreeId.get(summaryQuestionId)).toMatchObject({
      hasPendingQuestion: true,
      hasUnreadReport: false,
      dispatchIds: ['d-1', 'd-2']
    })
    expect(preGit.orchestrationSnapshot.byWorktreeId.get(summaryUnreadId)).toMatchObject({
      hasPendingQuestion: false,
      hasUnreadReport: true,
      dispatchIds: ['d-3', 'd-4']
    })
  })

  it('preserves releasedChatPanes on the orchestration snapshot when multi-repo folder workspaces are present', async () => {
    const summaryId = 'folder-1::/proj::workspace:33333333-3333-4333-8333-333333333333'
    const rootDir = '/workspaces/task-r'
    const member1 = composeWorktreeId('repo-a', `${rootDir}/repo-a`)
    const releasedChatPanes = new Map<string, number>([['tab-released:leaf-1', 1_700_000_123_456]])
    mockState.snapshot = {
      status: 'ok',
      byWorktreeId: new Map<string, BotOrchestrationWorktreeEvidence>([
        [member1, makeEvidence({ dispatchIds: ['d-r'] })]
      ]),
      releasedChatPanes
    }
    const metaById: Record<string, WorktreeMeta> = {
      [summaryId]: makeFolderMeta(rootDir, [{ repoId: 'repo-a', relativePath: 'repo-a' }])
    }
    const store = partialRuntimeStore({
      getBots: () => [],
      listAutomations: () => [],
      getWorktreeMetaForHost: (id) => metaById[id],
      getWorktreeMeta: (id) => metaById[id]
    })
    const runtime = new OrcaRuntimeService(store)

    const preGit = await collectBotCleanupPreGitContext({
      store,
      runtime,
      summaries: [makeSummary(summaryId, rootDir)],
      anyRuleEnabled: true,
      readAutomationIndex: () => ({
        status: 'ok',
        automationsById: new Map(),
        getRun: () => undefined,
        readRun: () => ({ status: 'ok', run: undefined }),
        recurringTargetWorktreeIds: new Set(),
        recurringBotTargetWorktreeIds: new Set()
      })
    })

    expect(preGit.orchestrationSnapshot.status).toBe('ok')
    if (preGit.orchestrationSnapshot.status !== 'ok') {
      throw new Error('expected ok snapshot')
    }
    expect(preGit.orchestrationSnapshot.releasedChatPanes?.get('tab-released:leaf-1')).toBe(
      1_700_000_123_456
    )
  })
})
