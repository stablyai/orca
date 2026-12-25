// Perf contract (STA-32069 / STA-32101 / #76438 / #76479): targetless `claude --continue` ownership
// checks must share lookups across candidate workspaces without triggering cold Git worktree scans,
// O(R * P) project scans, O(W * L) lineage rebuilds, or resolving trailing workspaces past a hit.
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
import type { Project } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeLineage } from '../../../shared/worktree/lineage-types'
import * as resolvedLineage from '../../../shared/worktree/lineage/resolved-worktree-lineage'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { invalidateWorktreeCatalogForRepo } from '../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../workspaces/catalog/repo-worktree-catalog-route'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  createScopedWorktreeReads,
  resolveScopedWorktreeIdRow
} from '../../runtime/workspaces/catalog/scoped-worktree-row-resolution'
import type { RepoWorktreeRowDeps } from '../../runtime/workspaces/catalog/repo-worktree-row-resolution'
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
  views: readonly AgentSessionConversationView[],
  onResolveWorkspace?: (workspaceId: string) => void
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resume-command-scope reads only `deps.store.listConversations`, `conversationsKeyedBy`, `resolveWorkspacePath`, and `createWorkspacePathResolver`.
  setStructuredAgentSessionHost({
    deps: {
      resolveWorkspacePath: (workspaceId: string) => {
        onResolveWorkspace?.(workspaceId)
        return runtime.resolveRuntimeWorkspacePath(workspaceId)
      },
      createWorkspacePathResolver: () => {
        const resolve = runtime.createRuntimeWorkspacePathResolver()
        return (workspaceId: string) => {
          onResolveWorkspace?.(workspaceId)
          return resolve(workspaceId)
        }
      },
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
          getProjects: () => [],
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
        // Cold catalog: scoped lookups share one repo-owner index across all W workspaces without cold Git scans.
        await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: unrelatedCwd,
          wslDistro: null
        })
        expect(rowLookupSpy).toHaveBeenCalledTimes(1)
        // One batched getRepoRegistrations wrapper (never rebuilt per workspace in runtimeFileTargetForWorktree).
        expect(execLookupSpy).toHaveBeenCalledTimes(1)
        expect(scanLocalRepoWorktreesForResolution).toHaveBeenCalledTimes(0)

        // Warm catalog with indexed getRepoRegistrations: zero full repo-list reads; 1 shared lookup wrapper.
        await runtime.readAgentWorkspaceSet('nonexistent-bot')
        getReposCalls = 0
        rowLookupSpy.mockClear()
        execLookupSpy.mockClear()
        scanLocalRepoWorktreesForResolution.mockClear()
        await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: unrelatedCwd,
          wslDistro: null
        })
        expect(rowLookupSpy).toHaveBeenCalledTimes(0)
        expect(execLookupSpy).toHaveBeenCalledTimes(1)
        expect(getReposCalls).toBe(0)
        expect(scanLocalRepoWorktreesForResolution).toHaveBeenCalledTimes(0)

        // Advance past the 1s resolvedWorktrees TTL so cold store-backed lookups run without Git fan-out.
        vi.advanceTimersByTime(2_000)
        getReposCalls = 0
        rowLookupSpy.mockClear()
        execLookupSpy.mockClear()
        scanLocalRepoWorktreesForResolution.mockClear()
        await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: unrelatedCwd,
          wslDistro: null
        })
        expect(rowLookupSpy).toHaveBeenCalledTimes(1)
        expect(execLookupSpy).toHaveBeenCalledTimes(1)
        expect(getReposCalls).toBe(1)
        expect(scanLocalRepoWorktreesForResolution).toHaveBeenCalledTimes(0)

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
          getProjects: () => [],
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

  it.each([20, 200])(
    'early-exits on first unpinned conflict and avoids cold Git/project/lineage scans at W=R=P=L=%i (STA-32101)',
    async (count) => {
      const { repos, worktreeByRepo, views } = makeReposAndChats(root, count)
      const unrelatedCwd = join(root, 'unrelated-cold-sta32101')
      const taskFolderRoot = join(root, 'task-folder-root')
      mkdirSync(unrelatedCwd)
      mkdirSync(taskFolderRoot)
      const projects: Project[] = []
      const lineageById: Record<string, WorktreeLineage> = {}
      for (let i = 0; i < count; i += 1) {
        const repoId = `repo-${i}`
        const parentId = `${repoId}::${worktreeByRepo.get(repoId)!}`
        const childId = `${repoId}::${join(root, `ws-${i}-child`)}`
        projects.push({
          id: `proj-${i}`,
          displayName: `proj-${i}`,
          badgeColor: '#000',
          sourceRepoIds: [repoId],
          createdAt: 1,
          updatedAt: 1
        })
        lineageById[childId] = {
          worktreeId: childId,
          parentWorktreeId: parentId,
          worktreeInstanceId: `inst-child-${i}`,
          parentWorktreeInstanceId: `inst-parent-${i}`,
          origin: 'cli',
          capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
          createdAt: 1
        }
        invalidateWorktreeCatalogForRepo(repoId)
      }
      const lastWorktreeId = `repo-${count - 1}::${worktreeByRepo.get(`repo-${count - 1}`)!}`
      const metaById = {
        [lastWorktreeId]: { ...makeWorktreeMeta(), taskFolderRoot }
      }
      const repoById = new Map(repos.map((repo) => [repo.id, repo]))
      let getReposCalls = 0
      let getProjectsCalls = 0
      let getLineageCalls = 0
      const runtime = new OrcaRuntimeService(
        partialRuntimeStore({
          getRepos: () => {
            getReposCalls += 1
            return [...repos]
          },
          getRepo: (id) => repoById.get(id),
          getRepoForHost: (id) => repoById.get(id),
          getRepoRegistrations: (id) => {
            const repo = repoById.get(id)
            return repo ? [repo] : []
          },
          getProjects: () => {
            getProjectsCalls += 1
            return [...projects]
          },
          getAllWorktreeLineage: () => {
            getLineageCalls += 1
            return { ...lineageById }
          },
          getAllWorktreeMeta: () => metaById,
          getWorktreeMeta: (id) => metaById[id],
          peekWorktreeMetaForHost: (id) => metaById[id],
          setWorktreeMeta: () => makeWorktreeMeta()
        })
      )

      const resolvedIds: string[] = []
      installHostForRuntime(runtime, views, (id) => resolvedIds.push(id))

      // First unpinned entry conflicts: must stop after resolving 1 workspace and 0 cold Git scans.
      await expect(
        assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: worktreeByRepo.get('repo-0')!,
          wslDistro: null
        })
      ).rejects.toThrow('agent_session_conflict')
      expect(resolvedIds).toHaveLength(1)
      expect(scanLocalRepoWorktreesForResolution).toHaveBeenCalledTimes(0)
      expect(getReposCalls).toBe(0)
      expect(getProjectsCalls).toBe(0)
      expect(getLineageCalls).toBe(0)

      // Cold unrelated cwd: 0 full repo copies, 0 cold Git scans, 0 project walks, 0 lineage rebuilds.
      resolvedIds.length = 0
      await assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
        cwd: unrelatedCwd,
        wslDistro: null
      })
      expect(resolvedIds).toHaveLength(count)
      expect(scanLocalRepoWorktreesForResolution).toHaveBeenCalledTimes(0)
      expect(getReposCalls).toBe(0)
      expect(getProjectsCalls).toBe(0)
      expect(getLineageCalls).toBe(0)

      // Still blocks a cold TaskFolder root resolved from metadata without any Git scan.
      await expect(
        assertLegacyAiVaultResumeCommandAllowed('claude -c', async () => undefined, {
          cwd: taskFolderRoot,
          wslDistro: null
        })
      ).rejects.toThrow('agent_session_conflict')
      expect(scanLocalRepoWorktreesForResolution).toHaveBeenCalledTimes(0)
    }
  )

  it.each([20, 200])(
    'shares one project-runtime index and one reverse-lineage index per ScopedWorktreeReads batch at R=P=L=%i (STA-32101)',
    async (count) => {
      const { repos, worktreeByRepo } = makeReposAndChats(root, count)
      const projects: Project[] = []
      const lineageById: Record<string, WorktreeLineage> = {}
      const ids: string[] = []
      for (let i = 0; i < count; i += 1) {
        const repoId = `repo-${i}`
        const parentId = `${repoId}::${worktreeByRepo.get(repoId)!}`
        const childId = `${repoId}::${join(root, `ws-${i}-child`)}`
        ids.push(parentId)
        projects.push({
          id: `proj-${i}`,
          displayName: `proj-${i}`,
          badgeColor: '#000',
          sourceRepoIds: [repoId],
          createdAt: 1,
          updatedAt: 1
        })
        lineageById[childId] = {
          worktreeId: childId,
          parentWorktreeId: parentId,
          worktreeInstanceId: `inst-child-${i}`,
          parentWorktreeInstanceId: `inst-parent-${i}`,
          origin: 'cli',
          capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
          createdAt: 1
        }
      }
      const repoById = new Map(repos.map((repo) => [repo.id, repo]))
      let getProjectsCalls = 0
      let getSettingsCalls = 0
      let getLineageCalls = 0
      const store = partialRuntimeStore({
        getRepos: () => [...repos],
        getRepo: (id) => repoById.get(id),
        getProjects: () => {
          getProjectsCalls += 1
          return [...projects]
        },
        getSettings: () => {
          getSettingsCalls += 1
          return {}
        },
        getAllWorktreeLineage: () => {
          getLineageCalls += 1
          return { ...lineageById }
        },
        setWorktreeMeta: () => makeWorktreeMeta()
      })
      const deps: RepoWorktreeRowDeps = {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveScopedWorktreeIdRow only reads partialRuntimeStore methods.
        store: store as unknown as RepoWorktreeRowDeps['store'],
        scanRepo: async (repo) => ({
          ok: true,
          worktrees: [
            {
              path: repo.path,
              head: '1234567890abcdef1234567890abcdef12345678',
              branch: 'refs/heads/main',
              isBare: false,
              isMainWorktree: true
            }
          ]
        }),
        listFolderWorkspaces: () => []
      }

      const reverseLineageSpy = vi.spyOn(resolvedLineage, 'buildWorktreeLineageChildrenIndex')
      try {
        const reads = createScopedWorktreeReads()
        const rows = await Promise.all(
          ids.map((id) => resolveScopedWorktreeIdRow(deps, id, undefined, reads))
        )
        expect(rows.every((row) => row !== null)).toBe(true)
        expect(getProjectsCalls).toBe(1)
        expect(getSettingsCalls).toBe(1)
        expect(getLineageCalls).toBe(1)
        expect(reverseLineageSpy).toHaveBeenCalledTimes(1)
      } finally {
        reverseLineageSpy.mockRestore()
      }
    }
  )
})
