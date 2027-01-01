// Perf contract: cold start on main-owned layout previously reloaded
// the full workspace layout (including saveWorkspaceLayout + diffStoredSession) once per chat tab
// in agent-session-tab-layout.ts and once per workspace in TerminalSurfaceIndex.sessionTabsOf,
// blocking main for 307-317 s at ~1,900 workspaces (chats x workspaces). Startup chat restore,
// sessionTabsOf, and unwatched readPartition must load the whole partition once, run zero
// diffStoredSession reports, and slice/partially reload only touched workspaces on writes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import { createLayoutFallbackWindowTracker } from '#shared/workspace-layout/layout-fallback-counters'
import type * as LoadModule from '#shared/workspace-layout/persistence/workspace-layout-load'
import type * as ReportModule from '#shared/workspace-layout/persistence/workspace-layout-load-report'
import { invalidateCachedSessionRefs } from '#shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { StateWriteListener } from '../../../persistence/loading-store/profile-writing/write-scheduling'
import type {
  WorkspaceSessionOperationListener,
  WorkspaceSessionWriteListener
} from '../../../persistence/loading-store/workspace-sessions/workspace-session-write-listeners'
import { FolderWorkspacePersistenceOperations } from '../../../persistence/restoring-sessions/folder-workspace-operations'
import { ProjectGroupPersistenceOperations } from '../../../persistence/tracking-repos/project-group-operations'
import { ProjectHostPersistenceOperations } from '../../../persistence/tracking-repos/project-host-operations'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import {
  resolveTwinRepoSessionHostId,
  type CachedWorktreeHost
} from '../../workspaces/session-hosts/twin-repo-session-host'
import { createChatTabLayoutQueue } from '../../session-tabs/chat/agent-session-tab-layout-queue'
import type { ChatTabChange } from '../../session-tabs/chat/agent-session-tab-layout'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

const counts = vi.hoisted(() => ({
  fullLoads: 0,
  partialLoads: 0,
  maxSliceWorkspaces: 0,
  diffReports: 0
}))

vi.mock('#shared/workspace-layout/persistence/workspace-layout-load', async (importOriginal) => {
  const actual = await importOriginal<typeof LoadModule>()
  return {
    ...actual,
    loadWorkspaceLayoutParts: (...args: Parameters<typeof actual.loadWorkspaceLayoutParts>) => {
      const workspaceCount = actual.workspaceKeys(args[1]).length
      if (workspaceCount >= 100) {
        counts.fullLoads++
      } else {
        counts.partialLoads++
        counts.maxSliceWorkspaces = Math.max(counts.maxSliceWorkspaces, workspaceCount)
      }
      return actual.loadWorkspaceLayoutParts(...args)
    }
  }
})

vi.mock(
  '#shared/workspace-layout/persistence/workspace-layout-load-report',
  async (importOriginal) => {
    const actual = await importOriginal<typeof ReportModule>()
    return {
      ...actual,
      diffStoredSession: (...args: Parameters<typeof actual.diffStoredSession>) => {
        counts.diffReports++
        return actual.diffStoredSession(...args)
      }
    }
  }
)

const WORKSPACES = 300
const CHATS = 150
const key = (n: number): string => `repo-1::/fleet/w${n}`
const leafId = (n: number): string =>
  `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function fleetWithChats(): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeGroupIdByWorktree: {},
    activeTabIdByWorktree: {}
  }
  for (let n = 0; n < WORKSPACES; n++) {
    const worktreeId = key(n)
    const termId = `t${n}`
    const groupId = `g${n}`
    session.tabsByWorktree[worktreeId] = [
      {
        id: termId,
        ptyId: `pty-${n}`,
        worktreeId,
        title: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[termId] = {
      root: { type: 'leaf', leafId: leafId(n) },
      activeLeafId: leafId(n),
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafId(n)]: `pty-${n}` }
    }
    const tabOrder = [termId]
    const unified: Tab[] = [
      {
        id: termId,
        entityId: termId,
        groupId,
        worktreeId,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    if (n < CHATS) {
      const sessionId = `chat-${n}`
      const chatTabId = `agent-session:${sessionId}`
      tabOrder.push(chatTabId)
      unified.push({
        id: chatTabId,
        entityId: sessionId,
        groupId,
        worktreeId,
        contentType: 'agent-session',
        agentSessionAgent: 'codex',
        label: `Codex ${n}`,
        customLabel: null,
        color: null,
        sortOrder: 1,
        createdAt: 2
      })
    }
    session.unifiedTabs![worktreeId] = unified
    session.tabGroups![worktreeId] = [
      { id: groupId, worktreeId, activeTabId: tabOrder[0]!, tabOrder }
    ]
    session.activeGroupIdByWorktree![worktreeId] = groupId
    session.activeTabIdByWorktree![worktreeId] = tabOrder[0]!
  }
  return session
}

describe('saved-partition-layout-cache startup scaling', () => {
  beforeEach(() => {
    invalidateCachedSessionRefs(LOCAL_EXECUTION_HOST_ID)
  })

  afterEach(() => {
    invalidateCachedSessionRefs(LOCAL_EXECUTION_HOST_ID)
  })

  it('loads the whole partition once across chat restoration, sessionTabsOf, and unwatched readPartition, with zero diffStoredSession calls', async () => {
    let session = fleetWithChats()
    counts.fullLoads = 0
    counts.partialLoads = 0
    counts.maxSliceWorkspaces = 0
    counts.diffReports = 0

    const store = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getAllWorkspaceSessionPartitionIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerationVersion: () => 0,
      getHeldLayouts: () => undefined,
      onWorkspaceSessionWritten: () => () => {},
      onWorkspaceSessionOperationEnded: () => () => {}
    }
    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null,
      paneStartFact: () => null
    })

    // 50 unwatched readPartition calls (e.g. startup terminal reconnect before window attaches).
    for (let i = 0; i < 50; i++) {
      expect(stream.readPartition(LOCAL_EXECUTION_HOST_ID)?.layout.workspaces[key(i)]).toBeDefined()
    }

    // 150 already-saved chat tabs checked through the startup queue.
    const queue = createChatTabLayoutQueue({
      sessionOf: () => session,
      hostIdOf: () => LOCAL_EXECUTION_HOST_ID,
      cacheOwner: () => store,
      apply: async (command, run) => {
        if (run?.admit && !run.admit([session])) {
          return { ok: false, code: 'tab_not_found', frameSeq: 0 }
        }
        const applied = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command)
        if (applied.session) {
          session = applied.session
        }
        return applied.value.ok
          ? { ok: true, result: applied.value.result, frameSeq: 0 }
          : { ok: false, code: applied.value.code, frameSeq: 0 }
      }
    })
    await queue(
      Array.from({ length: CHATS }, (_, n) => ({
        worktreeId: key(n),
        change: {
          open: {
            sessionId: `chat-${n}`,
            agent: 'codex' as const,
            tabId: `agent-session:chat-${n}`
          }
        } satisfies ChatTabChange
      }))
    )

    // 150 sessionTabsOf lookups during restoreStructuredAgentSessionTabsOnce.
    const index = new TerminalSurfaceIndex({
      reads: () => stream,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      savedSession: () => session,
      cacheOwner: () => store,
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })
    for (let n = 0; n < CHATS; n++) {
      expect(index.sessionTabsOf(key(n))?.tabs.some((tab) => tab.type === 'agent-session')).toBe(
        true
      )
    }

    expect(counts.fullLoads).toBe(1)
    expect(counts.diffReports).toBe(0)

    // Opening 10 missing legacy chats and closing 5 retired chats must never trigger another whole-partition load.
    const writes: { worktreeId: string; change: ChatTabChange }[] = [
      ...Array.from({ length: 10 }, (_, i) => ({
        worktreeId: key(CHATS + i),
        change: {
          open: {
            sessionId: `missing-${i}`,
            agent: 'claude' as const,
            tabId: `agent-session:missing-${i}`
          }
        } satisfies ChatTabChange
      })),
      ...Array.from({ length: 5 }, (_, i) => ({
        worktreeId: key(i),
        change: { close: `chat-${i}`, tabId: `agent-session:chat-${i}` } satisfies ChatTabChange
      }))
    ]
    await queue(writes)

    expect(counts.fullLoads).toBe(1)
    expect(counts.diffReports).toBe(0)
    // Clean sliced commits project directly without reloading via loadWorkspaceLayoutParts.
    expect(counts.partialLoads).toBe(0)
    expect(counts.maxSliceWorkspaces).toBeLessThanOrEqual(2)
    expect(
      index.sessionTabsOf(key(CHATS))?.tabs.some((tab) => tab.id === 'agent-session:missing-0')
    ).toBe(true)
    expect(index.sessionTabsOf(key(0))?.tabs.some((tab) => tab.id === 'agent-session:chat-0')).toBe(
      false
    )
  })

  // Perf contract (PR #100664): non-routing folder, repo, and group metadata writes preserve routes
  // so TerminalSurfaceIndex and WorkspaceLayoutStream avoid route rebuilds and shown-layout scans.
  it('preserves routes on non-routing catalog updates and invalidates on removal', async () => {
    let session = fleetWithChats()
    const state = getDefaultPersistedState('/fleet')
    const repo: Repo = {
      id: 'repo-1',
      path: '/fleet/repo-1',
      displayName: 'repo-1',
      badgeColor: '#146c54',
      addedAt: 1
    }
    state.repos = [repo]

    const sessionListeners = new Set<WorkspaceSessionWriteListener>()
    const operationListeners = new Set<WorkspaceSessionOperationListener>()
    const stateListeners = new Set<StateWriteListener>()
    let stateWrites = 0
    const emitStateWritten: StateWriteListener = (domains, options) => {
      stateWrites += 1
      for (const listener of stateListeners) {
        listener(domains, options)
      }
    }

    const groups = new ProjectGroupPersistenceOperations({
      runtime: { state },
      scheduleSave: emitStateWritten,
      removeWorkspaceLineageForRemovedFolder: () => {},
      pruneMobileClientTabSelections: () => {}
    })
    const folders = new FolderWorkspacePersistenceOperations({
      runtime: { state },
      scheduleSave: emitStateWritten,
      removeWorkspaceLineageForRemovedFolder: () => {},
      pruneMobileClientTabSelections: () => {},
      hydrateRepo: (entry) => entry
    })
    const hosts = new ProjectHostPersistenceOperations({
      runtime: { state },
      gitUsernameCache: new Map(),
      bumpLocalWorktreeScanGeneration: () => {},
      hydrateRepo: (entry) => entry,
      updateRepoBackedProjectHostSetup: () => null,
      updateIndependentProjectHostSetup: (setup) => setup,
      removeProjectForHost: () => {},
      scheduleSave: emitStateWritten
    })

    const parentGroup = groups.createProjectGroup({
      name: 'Team',
      parentPath: '/fleet',
      createdFrom: 'manual'
    })
    const childGroup = groups.createProjectGroup({
      name: 'Sub',
      parentPath: '/fleet/sub',
      createdFrom: 'manual'
    })
    const folder = folders.createFolderWorkspace({
      projectGroupId: parentGroup.id,
      name: 'Bot Home',
      folderPath: '/fleet/bot-home'
    })

    const store = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getAllWorkspaceSessionPartitionIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerationVersion: () => 0,
      getHeldLayouts: () => undefined,
      onWorkspaceSessionWritten: (listener: WorkspaceSessionWriteListener) => {
        sessionListeners.add(listener)
        return () => {
          sessionListeners.delete(listener)
        }
      },
      onWorkspaceSessionOperationEnded: (listener: WorkspaceSessionOperationListener) => {
        operationListeners.add(listener)
        return () => {
          operationListeners.delete(listener)
        }
      },
      onStateWritten: (listener: StateWriteListener) => {
        stateListeners.add(listener)
        return () => {
          stateListeners.delete(listener)
        }
      }
    }

    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null,
      paneStartFact: () => null
    })
    const sub = stream.subscribe(() => {})
    const index = new TerminalSurfaceIndex({
      reads: () => stream,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      savedSession: () => session,
      cacheOwner: () => store,
      onStateWritten: store.onStateWritten,
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })

    const renameWorkspace0 = (title: string) => {
      const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
        type: 'renameTab',
        workspace: key(0),
        tabId: 't0',
        kind: 'custom',
        title
      })
      expect(change.session).not.toBeNull()
      session = change.session!
      const written = new Set(change.workspaces ?? [key(0)])
      for (const listener of sessionListeners) {
        listener(LOCAL_EXECUTION_HOST_ID, written)
      }
      for (const listener of operationListeners) {
        listener([LOCAL_EXECUTION_HOST_ID])
      }
    }

    try {
      index.start()
      index.surfaces()
      const fallbacks = createLayoutFallbackWindowTracker()
      const writesBefore = stateWrites

      for (let i = 0; i < 5; i++) {
        expect(
          folders.updateFolderWorkspace(folder.id, {
            lastActivityAt: 1000 + i,
            smartTier: 'working',
            smartAt: 1000 + i,
            isUnread: i % 2 === 0
          })
        ).not.toBeNull()
        index.surfaces()
      }
      expect(folders.moveProjectToGroup(repo, parentGroup.id)).not.toBeNull()
      expect(hosts.setResolvedRepoGitUsername(repo, 'octocat')).toBe(true)
      expect(
        groups.updateProjectGroup(parentGroup.id, { isCollapsed: true, name: 'Team Renamed' })
      ).not.toBeNull()
      expect(
        groups.updateProjectGroups([{ groupId: parentGroup.id, updates: { tabOrder: 5 } }])
      ).toHaveLength(1)
      expect(
        groups.setProjectGroupParents([{ groupId: childGroup.id, parentGroupId: parentGroup.id }])
      ).toHaveLength(1)
      expect(stateWrites - writesBefore).toBe(10)

      renameWorkspace0('Next 1')
      index.surfaces()

      expect(fallbacks.read()).toBeNull()

      // Removing a folder changes routing membership and must still trigger route invalidation.
      expect(folders.removeFolderWorkspace(folder.id)).toBe(true)
      index.surfaces()
      renameWorkspace0('Next 2')

      expect(fallbacks.read()?.fallbacks).toEqual({
        'surface_index.routes_rebuild': 1,
        'projection.full_route': 1,
        'shown_layouts.full_scan': 1
      })
      await Promise.resolve()
    } finally {
      index.stop()
      sub.unsubscribe()
    }
  })

  // Perf contract (PR #100664): twin-repo host resolution indexes cachedWorktrees once per snapshot.
  it('indexes cachedWorktrees once per snapshot when resolving twin-repo session hosts', () => {
    const TWIN_WORKTREES = 200
    const REMOTE_HOST: ExecutionHostId = 'runtime:env-1'
    const emptySession = getDefaultWorkspaceSession()
    const twinStore = {
      getWorkspaceSession: () => emptySession,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID, REMOTE_HOST]
    }
    const twinRepos: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[] = [
      { id: 'repo-twin', executionHostId: LOCAL_EXECUTION_HOST_ID },
      { id: 'repo-twin', executionHostId: REMOTE_HOST }
    ]
    let idReads = 0
    const makeCachedWorktrees = (flipFirst: boolean): CachedWorktreeHost[] =>
      Array.from({ length: TWIN_WORKTREES }, (_, i) => {
        const id = `repo-twin::/fleet/twin-${i}`
        const hostId: ExecutionHostId =
          (i === 0 && flipFirst) || i % 2 === 1 ? REMOTE_HOST : LOCAL_EXECUTION_HOST_ID
        return {
          get id() {
            idReads += 1
            return id
          },
          hostId
        }
      })

    const firstSnapshot = makeCachedWorktrees(false)
    for (let i = 0; i < TWIN_WORKTREES; i++) {
      const resolved = resolveTwinRepoSessionHostId(
        twinStore,
        twinRepos,
        'repo-twin',
        `repo-twin::/fleet/twin-${i}`,
        firstSnapshot
      )
      expect(resolved).toBe(i % 2 === 1 ? REMOTE_HOST : LOCAL_EXECUTION_HOST_ID)
    }
    expect(idReads).toBe(TWIN_WORKTREES)

    // A replacement snapshot builds a fresh index and reflects updated host ownership immediately.
    const nextSnapshot = makeCachedWorktrees(true)
    expect(
      resolveTwinRepoSessionHostId(
        twinStore,
        twinRepos,
        'repo-twin',
        'repo-twin::/fleet/twin-0',
        nextSnapshot
      )
    ).toBe(REMOTE_HOST)
    expect(idReads).toBe(TWIN_WORKTREES * 2)
  })
})
