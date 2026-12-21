// Perf contract (STA-32069 / #76438): targetless `claude --continue` ownership checks must
// resolve candidate chat workspaces in one batch sharing a single repository/folder lookup rather
// than rebuilding the execution-host lookup per workspace in O(W * R).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import * as hostResolution from '../../../shared/execution-host/worktree-execution-host-resolution'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../shared/repository/repo-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { invalidateWorktreeCatalogForRepo } from '../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../workspaces/catalog/repo-worktree-catalog-route'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { assertLegacyAiVaultResumeCommandAllowed } from './structured-session-ownership'

const { scanLocalRepoWorktreesForResolution } = vi.hoisted(() => ({
  scanLocalRepoWorktreesForResolution: vi.fn()
}))

vi.mock('../../runtime/workspaces/catalog/repo-worktree-resolution-scan', () => ({
  scanLocalRepoWorktreesForResolution
}))

function makeClaudeChatView(index: number, workspaceId: string): AgentSessionConversationView {
  const sessionId = `claude-chat-${index}`
  const fixture = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  const record = {
    ...fixture,
    sessionId,
    provider: 'claude' as const,
    location: { ...fixture.location, workspaceId, wslDistro: null },
    providerHandleChain: [
      {
        ...fixture.providerHandleChain[0]!,
        handle: claudeProviderHandle(`provider-session-${index}`, null)
      }
    ]
  }
  return agentSessionConversationView(record)
}

function makeReposAndChats(root: string, count: number) {
  const repos: Repo[] = []
  const worktreeByRepo = new Map<string, string>()
  const views: AgentSessionConversationView[] = []
  for (let i = 0; i < count; i += 1) {
    const repoId = `repo-${i}`
    const wtPath = join(root, `ws-${i}`)
    mkdirSync(wtPath)
    repos.push({
      id: repoId,
      path: wtPath,
      displayName: repoId,
      badgeColor: '#000',
      addedAt: 1,
      kind: 'git'
    })
    worktreeByRepo.set(repoId, wtPath)
    views.push(makeClaudeChatView(i, `${repoId}::${wtPath}`))
  }
  return { repos, worktreeByRepo, views }
}

function makeWorktreeMeta() {
  return {
    displayName: '',
    comment: '',
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    isArchived: false,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    lastActivityAt: 1
  }
}

function installHostForRuntime(
  runtime: OrcaRuntimeService,
  views: readonly AgentSessionConversationView[]
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume-command-scope reads only `deps.store.listConversations`, `conversationsKeyedBy`, `resolveWorkspacePath`, and `resolveWorkspacePaths`.
  setStructuredAgentSessionHost({
    deps: {
      resolveWorkspacePath: (workspaceId: string) =>
        runtime.resolveRuntimeWorkspacePath(workspaceId),
      resolveWorkspacePaths: (workspaceIds: readonly string[]) =>
        runtime.resolveRuntimeWorkspacePaths(workspaceIds),
      store: {
        hostId: 'local',
        listConversations: () => views,
        conversationsKeyedBy: () => views,
        getRecord: () => null,
        getConversation: () => null
      }
    }
  } as never)
}

describe('claude continue resume-command-scope performance contract', () => {
  let root: string

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(10_000)
    root = mkdtempSync(join(tmpdir(), 'orca-claude-continue-perf-'))
    setWorktreeCatalogRouteResolver(null)
    scanLocalRepoWorktreesForResolution.mockReset()
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.useRealTimers()
    rmSync(root, { recursive: true, force: true })
  })

  it.each([20, 200])(
    'keeps repo lookup builds O(1) at W=R=%i across cold, warm, and TTL-expired indexed catalogs',
    async (count) => {
      const { repos, worktreeByRepo, views } = makeReposAndChats(root, count)
      const unrelatedCwd = join(root, 'unrelated-indexed')
      mkdirSync(unrelatedCwd)
      for (const repo of repos) {
        invalidateWorktreeCatalogForRepo(repo.id)
      }
      scanLocalRepoWorktreesForResolution.mockImplementation(async (repoPath: string) => ({
        ok: true,
        worktrees: [
          {
            path: repoPath,
            head: '1234567890abcdef1234567890abcdef12345678',
            branch: 'refs/heads/main',
            isBare: false,
            isMainWorktree: true
          }
        ]
      }))
      const repoById = new Map(repos.map((repo) => [repo.id, repo]))
      let getReposCalls = 0
      const runtime = new OrcaRuntimeService(
        partialRuntimeStore({
          getRepos: () => {
            getReposCalls += 1
            return [...repos]
          },
          getRepo: (id) => repoById.get(id),
          getRepoRegistrations: (id) => {
            const repo = repoById.get(id)
            return repo ? [repo] : []
          },
          setWorktreeMeta: () => makeWorktreeMeta()
        })
      )
      installHostForRuntime(runtime, views)

      const rowLookupSpy = vi.spyOn(hostResolution, 'createRepoRowExecutionHostLookup')
      const execLookupSpy = vi.spyOn(hostResolution, 'createRepoExecutionHostLookup')
      try {
        // Cold catalog: scoped lookups share one repo-owner index across all W workspaces.
        await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: unrelatedCwd,
          wslDistro: null
        })
        expect(rowLookupSpy).toHaveBeenCalledTimes(1)
        // One batched getRepoRegistrations wrapper (never rebuilt per workspace in runtimeFileTargetForWorktree).
        expect(execLookupSpy).toHaveBeenCalledTimes(1)

        // Warm catalog with indexed getRepoRegistrations: zero full repo-list reads; 1 shared lookup wrapper.
        await runtime.readAgentWorkspaceSet('nonexistent-bot')
        getReposCalls = 0
        rowLookupSpy.mockClear()
        execLookupSpy.mockClear()
        await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: unrelatedCwd,
          wslDistro: null
        })
        expect(rowLookupSpy).toHaveBeenCalledTimes(0)
        expect(execLookupSpy).toHaveBeenCalledTimes(1)
        expect(getReposCalls).toBe(0)

        // Advance past the 1s resolvedWorktrees TTL so scoped id lookups run against fresh repo observations.
        vi.advanceTimersByTime(2_000)
        getReposCalls = 0
        rowLookupSpy.mockClear()
        execLookupSpy.mockClear()
        await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: unrelatedCwd,
          wslDistro: null
        })
        expect(rowLookupSpy).toHaveBeenCalledTimes(1)
        expect(execLookupSpy).toHaveBeenCalledTimes(1)
        expect(getReposCalls).toBe(1)

        // Still blocks an owned workspace dir through the batched path.
        await expect(
          assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
            cwd: worktreeByRepo.get(`repo-${count - 1}`)!,
            wslDistro: null
          })
        ).rejects.toThrow('agent_session_conflict')
      } finally {
        rowLookupSpy.mockRestore()
        execLookupSpy.mockRestore()
      }
    }
  )

  it.each([20, 200])(
    'shares a single repo lookup at W=R=%i when store lacks getRepoRegistrations or workspaces are missing',
    async (count) => {
      const { repos, views } = makeReposAndChats(root, count)
      const unrelatedCwd = join(root, 'unrelated-unindexed')
      mkdirSync(unrelatedCwd)
      for (const repo of repos) {
        invalidateWorktreeCatalogForRepo(repo.id)
      }
      scanLocalRepoWorktreesForResolution.mockImplementation(async (repoPath: string) => ({
        ok: true,
        worktrees: [
          {
            path: repoPath,
            head: '1234567890abcdef1234567890abcdef12345678',
            branch: 'refs/heads/main',
            isBare: false,
            isMainWorktree: true
          }
        ]
      }))
      const repoById = new Map(repos.map((repo) => [repo.id, repo]))
      let getReposCalls = 0
      const runtime = new OrcaRuntimeService(
        partialRuntimeStore({
          getRepos: () => {
            getReposCalls += 1
            return [...repos]
          },
          getRepo: (id) => repoById.get(id),
          setWorktreeMeta: () => makeWorktreeMeta()
        })
      )
      await runtime.readAgentWorkspaceSet('nonexistent-bot')
      getReposCalls = 0
      installHostForRuntime(runtime, views)

      const rowLookupSpy = vi.spyOn(hostResolution, 'createRepoRowExecutionHostLookup')
      const execLookupSpy = vi.spyOn(hostResolution, 'createRepoExecutionHostLookup')
      try {
        // Warm catalog without getRepoRegistrations: single shared repo lookup across all W workspaces.
        await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: unrelatedCwd,
          wslDistro: null
        })
        expect(rowLookupSpy).toHaveBeenCalledTimes(1)
        expect(execLookupSpy).toHaveBeenCalledTimes(0)
        expect(getReposCalls).toBe(1)

        // Missing worktrees falling through to sshIdFallback also share one lookup across all W workspaces.
        const missingViews = views.map((view, index) => ({
          ...view,
          location: {
            ...view.location,
            workspaceId: `repo-${index}::${join(root, `deleted-${index}`)}`
          }
        }))
        installHostForRuntime(runtime, missingViews)
        getReposCalls = 0
        rowLookupSpy.mockClear()
        execLookupSpy.mockClear()
        await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: unrelatedCwd,
          wslDistro: null
        })
        expect(rowLookupSpy).toHaveBeenCalledTimes(1)
        expect(execLookupSpy).toHaveBeenCalledTimes(0)
        expect(getReposCalls).toBe(1)
      } finally {
        rowLookupSpy.mockRestore()
        execLookupSpy.mockRestore()
      }
    }
  )

  it.each([20, 200])(
    'reads folder catalog once across W=%i folder workspaces without O(W^2) scans',
    async (count) => {
      const unrelatedCwd = join(root, 'unrelated-folders')
      mkdirSync(unrelatedCwd)
      const folderWorkspaces: FolderWorkspace[] = []
      const views: AgentSessionConversationView[] = []
      for (let i = 0; i < count; i += 1) {
        const folderPath = join(root, `folder-${i}`)
        mkdirSync(folderPath)
        const id = `folder-id-${i}`
        folderWorkspaces.push({
          id,
          name: id,
          folderPath,
          projectGroupId: 'group-1',
          executionHostId: LOCAL_EXECUTION_HOST_ID,
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: i,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1
        })
        views.push(makeClaudeChatView(i, `folder:${id}`))
      }
      let getReposCalls = 0
      let getFoldersCalls = 0
      let getGroupsCalls = 0
      const runtime = new OrcaRuntimeService(
        partialRuntimeStore({
          getRepos: () => {
            getReposCalls += 1
            return []
          },
          getFolderWorkspaces: () => {
            getFoldersCalls += 1
            return [...folderWorkspaces]
          },
          getProjectGroups: () => {
            getGroupsCalls += 1
            return []
          }
        })
      )
      installHostForRuntime(runtime, views)

      await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
        cwd: unrelatedCwd,
        wslDistro: null
      })
      expect(getReposCalls).toBe(1)
      expect(getFoldersCalls).toBe(1)
      expect(getGroupsCalls).toBe(1)

      // Still blocks an owned folder workspace dir through the batched path.
      await expect(
        assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: folderWorkspaces[count - 1]!.folderPath,
          wslDistro: null
        })
      ).rejects.toThrow('agent_session_conflict')
    }
  )
})
