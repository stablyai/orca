import { expect } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceLineage } from '../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { BotItemsStore } from '../../bots/bot-items-store'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  collectWorkspaceCleanupWorkspaces,
  type WorkspaceCleanupWorkspace
} from './workspace-cleanup-run-evidence'
import { decideWorkspaceCleanups } from './workspace-cleanup-removal-step'
import { BOT_CLEANUP_IDLE_AT, BOT_CLEANUP_NOW } from './workspace-cleanup-bot-git-fixture'

export {
  BOT_CLEANUP_IDLE_AT,
  BOT_CLEANUP_NOW,
  BotCleanupTestResources,
  makeBotCleanupGitFixture,
  seedBotWorkerDispatch,
  type BotCleanupGitFixture
} from './workspace-cleanup-bot-git-fixture'

export function makeBotFixture(id = 'bot-1'): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal Bot fixture.
  return {
    id,
    name: 'Eng Bot',
    folderWorkspaceId: 'folder-bot-home',
    agent: 'codex',
    createdAt: 1
  } as Bot
}

export function makeBotWorktreeSummary(
  fixture: { repo: Repo; worktreeId: string; worktreePath: string },
  overrides: Partial<RuntimeWorktreePsSummary> = {}
): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Complete summary fixture for cleanup tests.
  return {
    workspaceKind: 'git' as const,
    worktreeId: fixture.worktreeId,
    repoId: fixture.repo.id,
    repo: fixture.repo.displayName,
    path: fixture.worktreePath,
    branch: 'bot/task-1',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'bot-task-1',
    workspaceStatus: 'active',
    sortOrder: 0,
    createdAt: BOT_CLEANUP_IDLE_AT,
    lastActivityAt: BOT_CLEANUP_IDLE_AT,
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
    status: 'inactive' as const,
    agents: [],
    ...overrides
  } as unknown as RuntimeWorktreePsSummary
}

export function makeBotCleanupPRInfo(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 101,
    title: 'Bot PR',
    state: 'merged',
    url: 'https://github.com/org/app/pull/101',
    checksStatus: 'success',
    updatedAt: '',
    mergeable: 'UNKNOWN',
    ...overrides
  }
}

export async function evaluateBotCleanupHarness(args: {
  fixture: { repo: Repo; worktreeId: string; worktreePath: string; headOid: string }
  summaryOverrides?: Partial<RuntimeWorktreePsSummary>
  db?: OrchestrationDb | null
  itemStore?: BotItemsStore | null
  botItemsReadFails?: boolean
  prCache?: PersistedState['githubCache']['pr']
  automations?: Automation[]
  automationRuns?: AutomationRun[]
  worktreeMeta?: WorktreeMeta
  workspaceLineage?: Record<string, WorkspaceLineage>
  bots?: Bot[]
  globalRules?: ReturnType<typeof getDefaultWorkspaceCleanupRules>
  repoOverride?: Repo['workspaceCleanupPolicy']
  unsavedEditorIds?: string[]
  now?: number
}): Promise<{
  workspace: WorkspaceCleanupWorkspace
  verdict: ReturnType<typeof evaluateWorkspaceCleanup>
  decided: Awaited<ReturnType<typeof decideWorkspaceCleanups>>[number]
  backfillCalls: number
}> {
  const now = args.now ?? BOT_CLEANUP_NOW
  const repo: Repo = {
    ...args.fixture.repo,
    ...(args.repoOverride ? { workspaceCleanupPolicy: args.repoOverride } : {})
  }
  const summary = makeBotWorktreeSummary(args.fixture, args.summaryOverrides)
  const store = partialRuntimeStore({
    getRepos: () => [repo],
    getBots: () => args.bots ?? [makeBotFixture()],
    getSettings: () => ({
      workspaceCleanupPolicy: args.globalRules ?? getDefaultWorkspaceCleanupRules()
    }),
    getGitHubCache: () => ({ pr: args.prCache ?? {}, issue: {} }),
    getWorktreeMeta: (id) => (id === args.fixture.worktreeId ? args.worktreeMeta : undefined),
    listAutomations: () => args.automations ?? [],
    listAutomationRuns: () => args.automationRuns ?? [],
    getAllWorkspaceLineage: () => args.workspaceLineage ?? {},
    getAllWorktreeLineage: () => ({}),
    getAllCrossStoreWorkspaceLineage: () => ({}),
    getWorkspaceSession: () =>
      ({
        openFilesByWorktree: args.unsavedEditorIds?.length
          ? Object.fromEntries(
              args.unsavedEditorIds.map((id) => [
                id,
                [{ path: '/tmp/a.ts', dirtyDraftContent: 'unsaved' }]
              ])
            )
          : {}
      }) as unknown as ReturnType<NonNullable<RuntimeStore['getWorkspaceSession']>>
  })
  let backfillCalls = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal runtime double implementing cleanup seams.
  const runtime = {
    getWorktreePs: async () => ({ worktrees: [summary], truncated: false }),
    getExistingOrchestrationDb: () => args.db ?? null,
    getLocalProvider: () => ({ listProcesses: async () => [] }),
    listTerminals: async () => ({ terminals: [], truncated: false }),
    hostPRCache: {
      backfill: async () => {
        backfillCalls += 1
      }
    },
    botItems: {
      openItemCleanupRefs: async () =>
        args.botItemsReadFails ? null : (args.itemStore?.openItemCleanupRefs() ?? [])
    }
  } as unknown as OrcaRuntimeService
  const workspaces = await collectWorkspaceCleanupWorkspaces({
    store,
    runtime,
    globalRules: args.globalRules ?? getDefaultWorkspaceCleanupRules(),
    now
  })
  expect(workspaces).toHaveLength(1)
  const workspace = workspaces[0]!
  const verdict = evaluateWorkspaceCleanup(workspace.input, workspace.policy, now)
  const [decided] = await decideWorkspaceCleanups(runtime, workspaces, now)
  return { workspace, verdict, decided: decided!, backfillCalls }
}
