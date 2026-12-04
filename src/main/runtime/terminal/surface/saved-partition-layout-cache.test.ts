// Restored chat tabs, session tabs, and unwatched partition reads using the shared saved-partition
// layout cache must match a fresh full loadWorkspaceLayout on every workspace and mutation.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  isLayoutCacheOracleError,
  LAYOUT_CACHE_ORACLE_ENV
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { projectSessionTabs } from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { loadWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import {
  chatTabLayoutCommand,
  loadChatTabLayout,
  withChatTabChanges,
  type ChatTabChange
} from '../../session-tabs/chat/agent-session-tab-layout'
import { createChatTabLayoutQueue } from '../../session-tabs/chat/agent-session-tab-layout-queue'
import {
  forgetSavedPartitionLayout,
  pruneSavedPartitionHosts,
  readSavedPartitionLayout
} from './saved-partition-layout-cache'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import * as partitionReload from './workspace-layout-partition-reload'
import { WorkspaceLayoutProjection } from './workspace-layout-projection'

const ownerSwitch = vi.hoisted(() => ({ main: true }))

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  get ORCA_LAYOUT_OWNER_IS_MAIN() {
    return ownerSwitch.main
  }
}))

const WORKSPACES = 40
const key = (n: number): string => `repo-1::/fleet/w${n}`
const leafId = (n: number): string =>
  `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function buildFleetWithChats(): {
  session: WorkspaceSessionState
  savedChats: { worktreeId: string; sessionId: string; tabId: string; agent: 'codex' | 'claude' }[]
  missingChats: {
    worktreeId: string
    sessionId: string
    tabId: string
    agent: 'codex' | 'claude'
  }[]
  retiredChats: { worktreeId: string; sessionId: string; tabId: string }[]
} {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeGroupIdByWorktree: {},
    activeTabIdByWorktree: {}
  }
  const savedChats: {
    worktreeId: string
    sessionId: string
    tabId: string
    agent: 'codex' | 'claude'
  }[] = []
  const missingChats: {
    worktreeId: string
    sessionId: string
    tabId: string
    agent: 'codex' | 'claude'
  }[] = []
  const retiredChats: { worktreeId: string; sessionId: string; tabId: string }[] = []

  for (let n = 0; n < WORKSPACES; n++) {
    const worktreeId = key(n)
    const termTabId = `t${n}`
    const groupId = `g${n}`
    session.tabsByWorktree[worktreeId] = [
      {
        id: termTabId,
        ptyId: `pty-${n}`,
        worktreeId,
        title: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 100 + n
      }
    ]
    session.terminalLayoutsByTabId[termTabId] = {
      root: { type: 'leaf', leafId: leafId(n) },
      activeLeafId: leafId(n),
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafId(n)]: `pty-${n}` }
    }
    const tabOrder = [termTabId]
    const unified: Tab[] = [
      {
        id: termTabId,
        entityId: termTabId,
        groupId,
        worktreeId,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 100 + n
      }
    ]
    // Populate saved chats on most workspaces, plus a few retired chats to close.
    if (n % 2 === 0) {
      const sessionId = `saved-chat-${n}`
      const tabId = `agent-session:${sessionId}`
      const agent = n % 4 === 0 ? ('codex' as const) : ('claude' as const)
      savedChats.push({ worktreeId, sessionId, tabId, agent })
      tabOrder.push(tabId)
      unified.push({
        id: tabId,
        entityId: sessionId,
        groupId,
        worktreeId,
        contentType: 'agent-session',
        agentSessionAgent: agent,
        label: `Chat ${n}`,
        customLabel: null,
        color: null,
        sortOrder: 1,
        createdAt: 200 + n
      })
    }
    if (n % 8 === 0) {
      const sessionId = `retired-chat-${n}`
      const tabId = `agent-session:${sessionId}`
      retiredChats.push({ worktreeId, sessionId, tabId })
      tabOrder.push(tabId)
      unified.push({
        id: tabId,
        entityId: sessionId,
        groupId,
        worktreeId,
        contentType: 'agent-session',
        agentSessionAgent: 'codex',
        label: `Retired ${n}`,
        customLabel: null,
        color: null,
        sortOrder: 2,
        createdAt: 300 + n
      })
    }
    if (n % 5 === 1) {
      const sessionId = `missing-chat-${n}`
      const tabId = `agent-session:${sessionId}`
      const agent = n % 2 === 0 ? ('codex' as const) : ('claude' as const)
      missingChats.push({ worktreeId, sessionId, tabId, agent })
    }
    const lastTabId = tabOrder.at(-1)!
    session.unifiedTabs![worktreeId] = unified
    session.tabGroups![worktreeId] = [{ id: groupId, worktreeId, activeTabId: lastTabId, tabOrder }]
    session.activeGroupIdByWorktree![worktreeId] = groupId
    session.activeTabIdByWorktree![worktreeId] = lastTabId
  }

  return { session, savedChats, missingChats, retiredChats }
}

/** Slow uncached baseline matching the pre-SP1 code path (loadWorkspaceLayout per lookup). */
function slowCommandNow(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  worktreeId: string,
  change: ChatTabChange
) {
  const loaded = loadWorkspaceLayout(hostId, session, nameBasedLoadContext())
  const activeGroupId = loaded.desktopView.activeGroupIdByWorktree?.[worktreeId]
  return chatTabLayoutCommand(
    loaded.layout.workspaces[worktreeId],
    activeGroupId,
    worktreeId,
    change
  )
}

function slowSessionTabsOf(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  worktreeId: string
) {
  const loaded = loadWorkspaceLayout(hostId, session, nameBasedLoadContext())
  const workspace = loaded.layout.workspaces[worktreeId]
  return workspace
    ? projectSessionTabs(worktreeId, workspace, loaded.desktopView, loaded.facts, false)
    : null
}

describe('saved-partition-layout-cache equivalence with full loadWorkspaceLayout', () => {
  const originalOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]

  afterEach(() => {
    ownerSwitch.main = true
    if (originalOracle === undefined) {
      delete process.env[LAYOUT_CACHE_ORACLE_ENV]
    } else {
      process.env[LAYOUT_CACHE_ORACLE_ENV] = originalOracle
    }
  })

  it('produces identical chat tab commands, persisted layouts, and sessionTabsOf rows across saved, missing, and retired chats', async () => {
    const { session: initial, savedChats, missingChats, retiredChats } = buildFleetWithChats()
    const owner = {}
    let cachedSession = initial
    let slowSession = initial

    const queuedChanges: { worktreeId: string; change: ChatTabChange }[] = [
      ...savedChats.map(({ worktreeId, sessionId, agent, tabId }) => ({
        worktreeId,
        change: { open: { sessionId, agent, tabId } } satisfies ChatTabChange
      })),
      ...missingChats.map(({ worktreeId, sessionId, agent, tabId }) => ({
        worktreeId,
        change: { open: { sessionId, agent, tabId } } satisfies ChatTabChange
      })),
      ...retiredChats.map(({ worktreeId, sessionId, tabId }) => ({
        worktreeId,
        change: { close: sessionId, tabId } satisfies ChatTabChange
      }))
    ]

    // Replay the exact startup queue on the new cached path.
    const queue = createChatTabLayoutQueue({
      sessionOf: () => cachedSession,
      hostIdOf: () => LOCAL_EXECUTION_HOST_ID,
      cacheOwner: () => owner,
      apply: async (command, run) => {
        if (run?.admit && !run.admit([cachedSession])) {
          return { ok: false, code: 'tab_not_found', frameSeq: 0 }
        }
        const applied = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, cachedSession, command)
        if (applied.session) {
          cachedSession = applied.session
        }
        return applied.value.ok
          ? { ok: true, result: applied.value.result, frameSeq: 0 }
          : { ok: false, code: applied.value.code, frameSeq: 0 }
      }
    })
    await queue(queuedChanges)

    // Replay the exact same sequence using the slow per-tab loadWorkspaceLayout path.
    for (const { worktreeId, change } of queuedChanges) {
      const command = slowCommandNow(LOCAL_EXECUTION_HOST_ID, slowSession, worktreeId, change)
      if (!command) {
        continue
      }
      const applied = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, slowSession, command)
      if (applied.session) {
        slowSession = applied.session
      }
    }

    // Final persisted layouts must be identical (ignoring createdAt timestamps on newly opened tabs).
    const stripCreatedAt = (value: unknown): unknown =>
      JSON.parse(JSON.stringify(value, (field, item) => (field === 'createdAt' ? 0 : item)))
    expect(stripCreatedAt(cachedSession)).toEqual(stripCreatedAt(slowSession))

    // Every workspace's sessionTabsOf must match the slow path exactly.
    const index = new TerminalSurfaceIndex({
      reads: () => null,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      savedSession: () => cachedSession,
      cacheOwner: () => owner,
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })
    for (let n = 0; n < WORKSPACES; n++) {
      const worktreeId = key(n)
      expect(index.sessionTabsOf(worktreeId)).toEqual(
        slowSessionTabsOf(LOCAL_EXECUTION_HOST_ID, cachedSession, worktreeId)
      )
    }

    // withChatTabChanges returns null for already-present chats and matches slow path for a new chat.
    expect(
      withChatTabChanges(LOCAL_EXECUTION_HOST_ID, cachedSession, savedChats[0]!.worktreeId, [
        { open: savedChats[0]! }
      ])
    ).toBeNull()
    const appended = withChatTabChanges(LOCAL_EXECUTION_HOST_ID, cachedSession, key(0), [
      { open: { sessionId: 'extra-chat', agent: 'codex', tabId: 'agent-session:extra-chat' } }
    ])
    expect(appended).not.toBeNull()
    expect(
      loadChatTabLayout(LOCAL_EXECUTION_HOST_ID, appended!, key(0)).loaded.layout.workspaces[
        key(0)
      ]?.tabs.some((tab) => tab.kind === 'agent-session' && tab.entityId === 'extra-chat')
    ).toBe(true)
  })

  it('reloads cleanly on view-only changes, non-workspace field changes, workspace deletions, and multiple hosts', () => {
    const { session: base } = buildFleetWithChats()
    const owner = {}
    const first = readSavedPartitionLayout(LOCAL_EXECUTION_HOST_ID, base, owner)

    // View-only change (activeGroupIdByWorktree) reloads only that workspace and keeps untouched workspaces shared.
    const viewChanged: WorkspaceSessionState = {
      ...base,
      activeGroupIdByWorktree: { ...base.activeGroupIdByWorktree, [key(0)]: 'g0-alt' },
      browserPagesByWorkspace: { [key(0)]: [] },
      activeWorktreeIdsOnShutdown: [key(0)]
    }
    const afterView = readSavedPartitionLayout(LOCAL_EXECUTION_HOST_ID, viewChanged, owner)
    const expectedView = loadWorkspaceLayout(
      LOCAL_EXECUTION_HOST_ID,
      viewChanged,
      nameBasedLoadContext()
    )
    expect(afterView.desktopView).toEqual(expectedView.desktopView)
    expect(afterView.layout.workspaces).toEqual(expectedView.layout.workspaces)
    expect(afterView.layout.workspaces[key(1)]).toBe(first.layout.workspaces[key(1)])

    // Non-workspace layout field change (closedTerminalTabTombstonesByTabId) falls back to whole load.
    const tombstoneChanged: WorkspaceSessionState = {
      ...viewChanged,
      closedTerminalTabTombstonesByTabId: {
        'closed-1': {
          worktreeId: key(2),
          closedAt: 1_800_000_000_000
        }
      }
    }
    const afterTombstone = readSavedPartitionLayout(
      LOCAL_EXECUTION_HOST_ID,
      tombstoneChanged,
      owner
    )
    const expectedTombstone = loadWorkspaceLayout(
      LOCAL_EXECUTION_HOST_ID,
      tombstoneChanged,
      nameBasedLoadContext()
    )
    expect(afterTombstone.layout.workspaces).toEqual(expectedTombstone.layout.workspaces)

    // Removing a workspace entirely drops it from the loaded layout.
    const { [key(3)]: _removedTabs, ...remainingTabs } = tombstoneChanged.tabsByWorktree
    const { [key(3)]: _removedUnified, ...remainingUnified } = tombstoneChanged.unifiedTabs!
    const { [key(3)]: _removedGroups, ...remainingGroups } = tombstoneChanged.tabGroups!
    const deleted: WorkspaceSessionState = {
      ...tombstoneChanged,
      tabsByWorktree: remainingTabs,
      unifiedTabs: remainingUnified,
      tabGroups: remainingGroups
    }
    const afterDelete = readSavedPartitionLayout(LOCAL_EXECUTION_HOST_ID, deleted, owner)
    expect(afterDelete.layout.workspaces[key(3)]).toBeUndefined()
    expect(Object.keys(afterDelete.layout.workspaces)).toEqual(
      Object.keys(
        loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, deleted, nameBasedLoadContext()).layout
          .workspaces
      )
    )

    // Another host partition using the same session object is keyed independently by hostId.
    const sshHost = parseExecutionHostId('ssh:host-1')!.id
    const sshLoaded = readSavedPartitionLayout(sshHost, deleted, owner)
    expect(sshLoaded.layout.hostId).toBe(sshHost)
    expect(readSavedPartitionLayout(LOCAL_EXECUTION_HOST_ID, deleted, owner).layout.hostId).toBe(
      LOCAL_EXECUTION_HOST_ID
    )
  })

  it('reloads a workspace when only activeGroupIdByWorktree changes so orphan browser tabs move groups', async () => {
    vi.resetModules()
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    const { readSavedPartitionLayout: readWithOracle } =
      await import('./saved-partition-layout-cache')
    const { session: base } = buildFleetWithChats()
    const ws = key(0)
    const owner = {}
    const withTwoGroupsAndOrphanBrowser: WorkspaceSessionState = {
      ...base,
      tabsByWorktree: {
        ...base.tabsByWorktree,
        [ws]: [
          ...base.tabsByWorktree[ws]!,
          {
            id: 't0-b',
            ptyId: 'pty-0-b',
            worktreeId: ws,
            title: 'Terminal 0B',
            customTitle: null,
            color: null,
            sortOrder: 1,
            createdAt: 150
          }
        ]
      },
      terminalLayoutsByTabId: {
        ...base.terminalLayoutsByTabId,
        't0-b': {
          root: { type: 'leaf', leafId: '10000000-0000-4000-8000-000000000000' },
          activeLeafId: '10000000-0000-4000-8000-000000000000',
          expandedLeafId: null,
          ptyIdsByLeafId: { '10000000-0000-4000-8000-000000000000': 'pty-0-b' }
        }
      },
      unifiedTabs: {
        ...base.unifiedTabs,
        [ws]: [
          ...base.unifiedTabs![ws]!,
          {
            id: 't0-b',
            entityId: 't0-b',
            groupId: 'g0-b',
            worktreeId: ws,
            contentType: 'terminal',
            label: 'Terminal 0B',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 150
          }
        ]
      },
      tabGroups: {
        ...base.tabGroups,
        [ws]: [
          { id: 'g0', worktreeId: ws, activeTabId: 't0', tabOrder: ['t0'] },
          { id: 'g0-b', worktreeId: ws, activeTabId: 't0-b', tabOrder: ['t0-b'] }
        ]
      },
      browserTabsByWorktree: {
        [ws]: [
          {
            id: 'orphan-browser-1',
            worktreeId: ws,
            url: 'https://example.com',
            title: 'Example',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 500
          }
        ]
      },
      activeGroupIdByWorktree: { ...base.activeGroupIdByWorktree, [ws]: 'g0' }
    }

    const loadedA = readWithOracle(LOCAL_EXECUTION_HOST_ID, withTwoGroupsAndOrphanBrowser, owner)
    const orphanTabId = loadedA.layout.workspaces[ws]!.tabs.find(
      (tab) => tab.kind === 'browser' && tab.entityId === 'orphan-browser-1'
    )?.id
    expect(orphanTabId).toBeDefined()
    expect(
      loadedA.layout.workspaces[ws]!.groups.find((group) => group.id === 'g0')?.tabOrder
    ).toContain(orphanTabId)

    // Change only activeGroupIdByWorktree[ws] from g0 to g0-b; oracle verifies against full recompute.
    const switchedActiveGroup: WorkspaceSessionState = {
      ...withTwoGroupsAndOrphanBrowser,
      activeGroupIdByWorktree: {
        ...withTwoGroupsAndOrphanBrowser.activeGroupIdByWorktree,
        [ws]: 'g0-b'
      }
    }
    const loadedB = readWithOracle(LOCAL_EXECUTION_HOST_ID, switchedActiveGroup, owner)
    const expectedB = loadWorkspaceLayout(
      LOCAL_EXECUTION_HOST_ID,
      switchedActiveGroup,
      nameBasedLoadContext()
    )
    expect(loadedB.layout.workspaces[ws]).toEqual(expectedB.layout.workspaces[ws])
    expect(
      loadedB.layout.workspaces[ws]!.groups.find((group) => group.id === 'g0-b')?.tabOrder
    ).toContain(orphanTabId)
    expect(loadedB.layout.workspaces[key(1)]).toBe(loadedA.layout.workspaces[key(1)])
  })

  it('bypasses the cache completely when ORCA_LAYOUT_OWNER_IS_MAIN is false', () => {
    ownerSwitch.main = false
    const { session } = buildFleetWithChats()
    const owner = {}
    const first = loadChatTabLayout(LOCAL_EXECUTION_HOST_ID, session, key(0), owner).loaded
    const second = loadChatTabLayout(LOCAL_EXECUTION_HOST_ID, session, key(0), owner).loaded
    expect(second).not.toBe(first)
    expect(second.layout.workspaces).toEqual(first.layout.workspaces)
  })

  it('releases cached host partitions when a host is forgotten or pruned', () => {
    const { session: base } = buildFleetWithChats()
    const owner = {}
    const sshHost = parseExecutionHostId('ssh:gone-host')!.id
    const first = readSavedPartitionLayout(sshHost, base, owner)

    // While retained, a single-workspace edit incrementally shares untouched workspaces.
    const edited1: WorkspaceSessionState = {
      ...base,
      activeGroupIdByWorktree: { ...base.activeGroupIdByWorktree, [key(0)]: 'g0-alt' }
    }
    const incremental = readSavedPartitionLayout(sshHost, edited1, owner)
    expect(incremental.layout.workspaces[key(1)]).toBe(first.layout.workspaces[key(1)])

    // After forgetting the host, the previous partition is gone so a new read loads fresh.
    forgetSavedPartitionLayout(owner, sshHost)
    const edited2: WorkspaceSessionState = {
      ...edited1,
      activeGroupIdByWorktree: { ...edited1.activeGroupIdByWorktree, [key(0)]: 'g0' }
    }
    const afterForget = readSavedPartitionLayout(sshHost, edited2, owner)
    expect(afterForget.layout.workspaces[key(1)]).not.toBe(incremental.layout.workspaces[key(1)])

    // Pruning hosts absent from the active host list drops them too.
    pruneSavedPartitionHosts(owner, [LOCAL_EXECUTION_HOST_ID])
    const edited3: WorkspaceSessionState = {
      ...edited2,
      activeGroupIdByWorktree: { ...edited2.activeGroupIdByWorktree, [key(0)]: 'g0-alt' }
    }
    const afterPrune = readSavedPartitionLayout(sshHost, edited3, owner)
    expect(afterPrune.layout.workspaces[key(1)]).not.toBe(afterForget.layout.workspaces[key(1)])
  })

  it('verifies unwatched WorkspaceLayoutProjection reads against the runtime context under ORCA_LAYOUT_CACHE_ORACLE=1', async () => {
    vi.resetModules()
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    const { WorkspaceLayoutProjection: OracleProjection } =
      await import('./workspace-layout-projection')
    const { session } = buildFleetWithChats()
    const store = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      // Inconsistent mock: reports bindingVersion=0 while returning a non-undefined generation.
      getPtyBindingGeneration: (_hostId: ExecutionHostId, leaf: string) =>
        leaf === leafId(0) ? 99 : undefined,
      getPtyBindingGenerationVersion: () => 0,
      getHeldLayouts: () => undefined
    }
    const projection = new OracleProjection({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID
    })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      let caught: unknown
      try {
        projection.loaded(LOCAL_EXECUTION_HOST_ID, false)
      } catch (error) {
        caught = error
      }
      expect(isLayoutCacheOracleError(caught)).toBe(true)
      expect(String(caught)).toContain('ptyGeneration')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('shares the saved-partition cache on unwatched WorkspaceLayoutProjection reads and overlays binding generations or held layouts without a second full load', () => {
    const { session } = buildFleetWithChats()
    let bindingVersion = 0
    const generations = new Map<string, number>()
    let heldLayouts: Record<string, { views?: Record<string, never> }> | undefined
    const store = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getPtyBindingGeneration: (_hostId: ExecutionHostId, leaf: string) => generations.get(leaf),
      getPtyBindingGenerations: () => (generations.size > 0 ? generations : undefined),
      getPtyBindingGenerationVersion: () => bindingVersion,
      getHeldLayouts: () => heldLayouts
    }
    const projection = new WorkspaceLayoutProjection({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID
    })

    const wholeSpy = vi.spyOn(partitionReload, 'loadWholePartition')
    try {
      // Cold start (bindingVersion === 0, no held views): shares the exact cached object with loadChatTabLayout.
      const cold = projection.loaded(LOCAL_EXECUTION_HOST_ID, false)
      const chatRead = loadChatTabLayout(LOCAL_EXECUTION_HOST_ID, session, key(0), store).loaded
      expect(cold).toBe(chatRead)
      expect(wholeSpy).toHaveBeenCalledTimes(1)

      // After a binding generation bump, unwatched read reflects the new generation via overlay with zero extra whole loads.
      bindingVersion = 2
      generations.set(leafId(0), 2)
      const afterBump = projection.loaded(LOCAL_EXECUTION_HOST_ID, false)
      expect(wholeSpy).toHaveBeenCalledTimes(1)
      expect(afterBump).not.toBe(cold)
      expect(afterBump?.layout.workspaces[key(0)]?.leaves?.[leafId(0)]?.ptyGeneration).toBe(2)
      expect(afterBump?.layout.workspaces[key(1)]).toBe(cold?.layout.workspaces[key(1)])
      expect(projection.loaded(LOCAL_EXECUTION_HOST_ID, false)).toBe(afterBump)
      // Base saved-partition reader never sees runtime ptyGeneration.
      expect(
        loadChatTabLayout(LOCAL_EXECUTION_HOST_ID, session, key(0), store).loaded.layout.workspaces[
          key(0)
        ]?.leaves?.[leafId(0)]?.ptyGeneration
      ).toBeUndefined()

      // Changing heldLayouts reference invalidates the unwatched overlay without reloading the saved partition.
      heldLayouts = { [key(0)]: {} }
      const afterHeld = projection.loaded(LOCAL_EXECUTION_HOST_ID, false)
      expect(wholeSpy).toHaveBeenCalledTimes(1)
      expect(afterHeld).not.toBe(afterBump)
    } finally {
      wholeSpy.mockRestore()
    }
  })

  it('uses one shared saved-partition cache across projection and chat-tab reads, including writes, shared-ref moves, and transient tabs', () => {
    const { session } = buildFleetWithChats()
    let currentSession = session
    const store = {
      getWorkspaceSession: () => currentSession,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerations: () => undefined,
      getPtyBindingGenerationVersion: () => 0,
      getHeldLayouts: () => ({})
    }
    const projection = new WorkspaceLayoutProjection({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID
    })

    const wholeSpy = vi.spyOn(partitionReload, 'loadWholePartition')
    try {
      projection.project()
      expect(wholeSpy).toHaveBeenCalledTimes(1)

      const watched = projection.loaded(LOCAL_EXECUTION_HOST_ID, true)
      const chatRead = loadChatTabLayout(
        LOCAL_EXECUTION_HOST_ID,
        currentSession,
        key(0),
        store
      ).loaded
      expect(watched).toBe(chatRead)
      expect(wholeSpy).toHaveBeenCalledTimes(1)

      // First write: projection reloads first, then saved-partition-layout-cache hits the same cached entry with zero full loads.
      const edit1 = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, currentSession, {
        type: 'openAgentSessionTab',
        workspace: key(0),
        sessionId: 'seeded-write-1',
        agent: 'codex',
        tabId: 'agent-session:seeded-write-1'
      })
      expect(edit1.session).not.toBeNull()
      currentSession = edit1.session!
      projection.invalidate(LOCAL_EXECUTION_HOST_ID, new Set(edit1.workspaces ?? [key(0)]))
      projection.project()
      const afterWrite1 = readSavedPartitionLayout(LOCAL_EXECUTION_HOST_ID, currentSession, store)
      expect(wholeSpy).toHaveBeenCalledTimes(1)
      expect(afterWrite1.layout.workspaces[key(1)]).toBe(watched?.layout.workspaces[key(1)])
      expect(afterWrite1.layout.workspaces).toEqual(
        loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, currentSession, nameBasedLoadContext()).layout
          .workspaces
      )

      // Second write in reverse order: saved-partition-layout-cache reloads first, then projection hits the same entry.
      const edit2 = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, currentSession, {
        type: 'openAgentSessionTab',
        workspace: key(2),
        sessionId: 'seeded-write-2',
        agent: 'claude',
        tabId: 'agent-session:seeded-write-2'
      })
      expect(edit2.session).not.toBeNull()
      currentSession = edit2.session!
      const afterWrite2 = readSavedPartitionLayout(LOCAL_EXECUTION_HOST_ID, currentSession, store)
      projection.invalidate(LOCAL_EXECUTION_HOST_ID, new Set(edit2.workspaces ?? [key(2)]))
      projection.project()
      const watchedAfterWrite2 = projection.loaded(LOCAL_EXECUTION_HOST_ID, true)
      expect(wholeSpy).toHaveBeenCalledTimes(1)
      const expected2 = loadWorkspaceLayout(
        LOCAL_EXECUTION_HOST_ID,
        currentSession,
        nameBasedLoadContext()
      ).layout.workspaces
      expect(afterWrite2.layout.workspaces).toEqual(expected2)
      expect(watchedAfterWrite2?.layout.workspaces).toEqual(expected2)

      // Third write moving a terminal pane to a new tab (changes shared leaf refs): still one cache, zero extra whole loads.
      const split = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, currentSession, {
        type: 'splitPane',
        workspace: key(3),
        tabId: 't3',
        leafId: leafId(3),
        newLeafId: leafId(300),
        direction: 'vertical'
      })
      expect(split.session).not.toBeNull()
      currentSession = split.session!
      projection.invalidate(LOCAL_EXECUTION_HOST_ID, new Set(split.workspaces ?? [key(3)]))
      projection.project()
      const moved = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, currentSession, {
        type: 'movePaneToNewTab',
        workspace: key(3),
        tabId: 't3',
        leafId: leafId(300),
        groupId: 'g3',
        index: 1
      })
      expect(moved.session).not.toBeNull()
      currentSession = moved.session!
      const afterMoveSaved = readSavedPartitionLayout(
        LOCAL_EXECUTION_HOST_ID,
        currentSession,
        store
      )
      projection.invalidate(LOCAL_EXECUTION_HOST_ID, new Set(moved.workspaces ?? [key(3)]))
      projection.project()
      const afterMoveWatched = projection.loaded(LOCAL_EXECUTION_HOST_ID, true)
      expect(wholeSpy).toHaveBeenCalledTimes(1)
      const expectedMove = loadWorkspaceLayout(
        LOCAL_EXECUTION_HOST_ID,
        currentSession,
        nameBasedLoadContext()
      ).layout.workspaces
      expect(afterMoveSaved.layout.workspaces).toEqual(expectedMove)
      expect(afterMoveWatched?.layout.workspaces).toEqual(expectedMove)
    } finally {
      wholeSpy.mockRestore()
    }

    // A session holding a transient diff tab without a held view still loads the base partition ONCE;
    // the runtime overlay prunes the transient tab for projection while name-based readers keep it.
    const withTransient: WorkspaceSessionState = {
      ...session,
      unifiedTabs: {
        ...session.unifiedTabs,
        [key(0)]: [
          ...(session.unifiedTabs?.[key(0)] ?? []),
          {
            id: 'transient-diff-tab',
            entityId: 'diff::file.ts',
            groupId: 'g0',
            worktreeId: key(0),
            contentType: 'diff',
            label: 'file.ts',
            customLabel: null,
            color: null,
            sortOrder: 99,
            createdAt: 100
          }
        ]
      }
    }
    const transientStore = {
      ...store,
      getWorkspaceSession: () => withTransient
    }
    const transientProjection = new WorkspaceLayoutProjection({
      store: () => transientStore,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID
    })
    const transientWholeSpy = vi.spyOn(partitionReload, 'loadWholePartition')
    try {
      transientProjection.project()
      const watchedTransient = transientProjection.loaded(LOCAL_EXECUTION_HOST_ID, true)
      const chatTransient = loadChatTabLayout(
        LOCAL_EXECUTION_HOST_ID,
        withTransient,
        key(0),
        transientStore
      ).loaded
      expect(transientWholeSpy).toHaveBeenCalledTimes(1)
      expect(watchedTransient).not.toBe(chatTransient)
      expect(watchedTransient?.layout.workspaces[key(1)]).toBe(
        chatTransient.layout.workspaces[key(1)]
      )
      expect(
        watchedTransient?.layout.workspaces[key(0)]?.tabs.some(
          (tab) => tab.id === 'transient-diff-tab'
        )
      ).toBe(false)
      expect(
        chatTransient.layout.workspaces[key(0)]?.tabs.some((tab) => tab.id === 'transient-diff-tab')
      ).toBe(true)
    } finally {
      transientWholeSpy.mockRestore()
    }
  })

  it('runs full-recompute oracle checks when ORCA_LAYOUT_CACHE_ORACLE=1 and throws if cached state drifts', async () => {
    vi.resetModules()
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    const { readSavedPartitionLayout: readWithOracle } =
      await import('./saved-partition-layout-cache')
    const { session } = buildFleetWithChats()
    const owner = {}

    // First call populates; second call hits cache and passes oracle check against full recompute.
    const first = readWithOracle(LOCAL_EXECUTION_HOST_ID, session, owner)
    expect(readWithOracle(LOCAL_EXECUTION_HOST_ID, session, owner)).toBe(first)

    // Incremental reload also passes the oracle check.
    const opened = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'openAgentSessionTab',
      workspace: key(1),
      sessionId: 'oracle-chat',
      agent: 'codex',
      tabId: 'agent-session:oracle-chat'
    })
    expect(opened.session).not.toBeNull()
    const reloaded = readWithOracle(LOCAL_EXECUTION_HOST_ID, opened.session!, owner)
    expect(
      reloaded.layout.workspaces[key(1)]?.tabs.some((tab) => tab.entityId === 'oracle-chat')
    ).toBe(true)

    // Corrupting the cached workspace proves the oracle catches drift instead of silently passing.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      reloaded.layout.workspaces[key(1)]!.tabs = []
      let caught: unknown
      try {
        readWithOracle(LOCAL_EXECUTION_HOST_ID, opened.session!, owner)
      } catch (error) {
        caught = error
      }
      expect(isLayoutCacheOracleError(caught)).toBe(true)
      expect(String(caught)).toContain('saved-partition-layout-cache')
    } finally {
      consoleError.mockRestore()
    }
  })
})
