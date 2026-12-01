import { expect } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import type { PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorkspaceLineage, WorktreeLineage } from '../../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { evaluateWorkspaceCleanup } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { BotItemCleanupRefFilter } from '../../bots/bot-items-reads'
import type { BotItemsStore } from '../../bots/bot-items-store'
import {
  getStructuredAgentSessionHost,
  setStructuredAgentSessionHost
} from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  collectWorkspaceCleanupWorkspaces,
  type WorkspaceCleanupWorkspace
} from './workspace-cleanup-run-evidence'
import { decideWorkspaceCleanups } from './workspace-cleanup-removal-step'
import {
  BOT_CLEANUP_IDLE_AT,
  BOT_CLEANUP_NOW,
  BOT_STARTER_SESSION_ID
} from './workspace-cleanup-bot-git-fixture'

export {
  BOT_CLEANUP_IDLE_AT,
  BOT_CLEANUP_NOW,
  BOT_STARTER_SESSION_ID,
  BotCleanupTestResources,
  makeBotCleanupGitFixture,
  seedBotWorkerDispatch,
  type BotCleanupGitFixture
} from './workspace-cleanup-bot-git-fixture'

export type StructuredHostStub = {
  deps: {
    store: {
      getConversation: (id: string) => unknown
      listConversations: () => unknown[]
      getVisibleSessionTabIndex: () => { present: boolean; sessionIds: string[] }
      listWorkspaceSessions: (location: {
        executionHostId: string
        wslDistro: string | null
        workspaceId: string
        workspaceKind: string
      }) => { sessionIds: string[]; hasUnreadable: boolean }
    }
  }
  readStatusSummary?: (
    sessionId: string
  ) =>
    | { usageLimitContinue?: { state: 'scheduled' | 'off'; resetsAt: number; continueAt?: number } }
    | undefined
  readUsageLimitContinue?: (
    sessionId: string
  ) => Promise<{ state: 'scheduled' | 'off'; resetsAt: number; continueAt?: number } | undefined>
  usageLimitContinue?: {
    readColdState: (
      sessionId: string,
      options?: { signal?: AbortSignal }
    ) => Promise<
      | { state: 'scheduled' | 'off'; resetsAt: number; continueAt?: number }
      | undefined
      | 'unmigrated'
    >
  }
}

export function makeStructuredHostStub(
  overrides: {
    workspaceSessionIds?: string[]
    workspaceSessionsById?: Record<string, string[]>
    hasUnreadable?: boolean
    readStatusSummary?: StructuredHostStub['readStatusSummary']
    readUsageLimitContinue?: StructuredHostStub['readUsageLimitContinue']
    readColdUsageLimitContinue?: NonNullable<
      StructuredHostStub['usageLimitContinue']
    >['readColdState']
  } = {}
): StructuredHostStub {
  const botRecord = {
    sessionId: BOT_STARTER_SESSION_ID,
    agent: 'codex',
    title: 'Home Chat',
    lastActivityAt: BOT_CLEANUP_IDLE_AT,
    createdAt: BOT_CLEANUP_IDLE_AT,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder:folder-bot-home',
      workspaceKind: 'folder'
    },
    paneKey: 'chat:1',
    closed: false
  }
  return {
    deps: {
      store: {
        getConversation: (id: string) => (id === BOT_STARTER_SESSION_ID ? botRecord : null),
        listConversations: () => [botRecord],
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [BOT_STARTER_SESSION_ID] }),
        listWorkspaceSessions: (location) => ({
          sessionIds:
            overrides.workspaceSessionsById?.[location.workspaceId] ??
            overrides.workspaceSessionIds ??
            [],
          hasUnreadable: overrides.hasUnreadable ?? false
        })
      }
    },
    readStatusSummary: overrides.readStatusSummary,
    readUsageLimitContinue: overrides.readUsageLimitContinue,
    ...(overrides.readColdUsageLimitContinue
      ? { usageLimitContinue: { readColdState: overrides.readColdUsageLimitContinue } }
      : {})
  }
}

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
  orchestrationDbThrows?: boolean
  itemStore?: BotItemsStore | null
  botItemsReadFails?: boolean
  prCache?: PersistedState['githubCache']['pr']
  automations?: Automation[]
  automationRuns?: AutomationRun[]
  worktreeMeta?: WorktreeMeta
  worktreeMetaById?: Record<string, WorktreeMeta>
  workspaceLineage?: Record<string, WorkspaceLineage>
  worktreeLineage?: Record<string, WorktreeLineage>
  bots?: Bot[]
  globalRules?: ReturnType<typeof getDefaultWorkspaceCleanupRules>
  repoOverride?: Repo['workspaceCleanupPolicy']
  unsavedEditorIds?: string[]
  now?: number
  skipDefaultStructuredHost?: boolean
  ensureStructuredAgentSessionHost?: () => Promise<void>
  onOpenItemCleanupRefs?: (filter?: BotItemCleanupRefFilter) => Promise<void> | void
}): Promise<{
  workspace: WorkspaceCleanupWorkspace
  verdict: ReturnType<typeof evaluateWorkspaceCleanup>
  decided: Awaited<ReturnType<typeof decideWorkspaceCleanups>>[number]
  backfillCalls: number
}> {
  const now = args.now ?? BOT_CLEANUP_NOW
  const installedDefaultHost = !args.skipDefaultStructuredHost && !getStructuredAgentSessionHost()
  if (installedDefaultHost) {
    setStructuredAgentSessionHost(makeStructuredHostStub() as never)
  }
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
    getWorktreeMeta: (id) =>
      args.worktreeMetaById?.[id] ??
      (id === args.fixture.worktreeId ? args.worktreeMeta : undefined),
    listAutomations: () => args.automations ?? [],
    listAutomationRuns: () => args.automationRuns ?? [],
    getAllWorkspaceLineage: () => args.workspaceLineage ?? {},
    getWorktreeLineage: (id) => args.worktreeLineage?.[id],
    getAllWorktreeLineage: () => args.worktreeLineage ?? {},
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
    getExistingOrchestrationDb: () => {
      if (args.orchestrationDbThrows) {
        throw new Error('SQLITE_CORRUPT')
      }
      return args.db ?? null
    },
    ...(args.ensureStructuredAgentSessionHost
      ? { ensureStructuredAgentSessionHost: args.ensureStructuredAgentSessionHost }
      : {}),
    getLocalProvider: () => ({ listProcesses: async () => [] }),
    listTerminals: async () => ({ terminals: [], truncated: false }),
    hostPRCache: {
      backfill: async () => {
        backfillCalls += 1
      }
    },
    botItems: {
      openItemCleanupRefs: async (filter?: BotItemCleanupRefFilter) => {
        await args.onOpenItemCleanupRefs?.(filter)
        return args.botItemsReadFails ? null : (args.itemStore?.openItemCleanupRefs(filter) ?? [])
      }
    }
  } as unknown as OrcaRuntimeService
  try {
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
  } finally {
    if (installedDefaultHost) {
      setStructuredAgentSessionHost(null)
    }
  }
}
