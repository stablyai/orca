// Parity, leak-prevention, and full-recompute oracle tests for the consolidated single saved-partition cache + thin runtime overlay.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { executionHostOfPartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  diffJsonValues,
  diffStringOrder,
  diffStringSets,
  isLayoutCacheOracleError,
  LAYOUT_CACHE_ORACLE_ENV
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { projectSessionTabs } from '../../../../shared/workspace-layout/old-client/old-client-session-tabs-projection'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  publishWorkspaceLayout,
  type PublishedWorkspaceLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { LayoutEditorView } from '../../../../shared/workspace-layout/editor-tabs/layout-editor-view'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { applyPtyBinding } from '../../../persistence/loading-store/terminal-bindings/pty-binding-session-update'
import {
  bumpPtyBindingGeneration,
  ptyBindingGenerationOf,
  ptyBindingGenerationsForHost,
  ptyBindingGenerationVersion
} from '../../../persistence/loading-store/terminal-bindings/pty-binding-generations'
import type { PartitionHeldLayout } from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { reconcileOrphanedRuntimeSessions } from '../../../ipc/runtime-environments/catalog/runtime-environment-session-reconcile'
import { retireRemovedRuntimeEnvironment } from '../../../ipc/runtime-environments/catalog/runtime-environment-removal-cleanup'
import { loadChatTabLayout } from '../../session-tabs/chat/agent-session-tab-layout'
import { readSavedPartitionLayout } from './saved-partition-layout-cache'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import * as partitionReload from './workspace-layout-partition-reload'
import {
  runtimeLayoutLoadContext,
  WorkspaceLayoutProjection,
  type ProjectionStore
} from './workspace-layout-projection'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

const ownerSwitch = vi.hoisted(() => ({ main: true }))

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  get ORCA_LAYOUT_OWNER_IS_MAIN() {
    return ownerSwitch.main
  }
}))

const key = (n: number): string => `repo-1::/overlay/w${n}`
const leafId = (n: number): string =>
  `${n.toString(16).padStart(8, '0')}-1111-4000-8000-000000000000`

function makeTab(
  id: string,
  worktreeId: string,
  groupId: string,
  contentType: 'diff' | 'check-details',
  entityId: string,
  label: string,
  sortOrder: number,
  lastFocusedAt?: number
) {
  return {
    id,
    entityId,
    groupId,
    worktreeId,
    contentType,
    label,
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: 200 + sortOrder,
    ...(lastFocusedAt !== undefined ? { lastFocusedAt } : {})
  }
}

function buildSession(count: number, prefix = ''): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeGroupIdByWorktree: {},
    activeTabIdByWorktree: {}
  }
  for (let n = 0; n < count; n++) {
    const ws = `${prefix}${key(n)}`
    const termId = `${prefix}t${n}`
    const groupId = `${prefix}g${n}`
    const leaf = leafId(n + 1)
    session.tabsByWorktree[ws] = [
      {
        id: termId,
        ptyId: `${prefix}pty-${n}`,
        worktreeId: ws,
        title: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 100 + n
      }
    ]
    session.terminalLayoutsByTabId[termId] = {
      root: { type: 'leaf', leafId: leaf },
      activeLeafId: leaf,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leaf]: `${prefix}pty-${n}` }
    }
    session.unifiedTabs![ws] = [
      {
        id: termId,
        entityId: termId,
        groupId,
        worktreeId: ws,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 100 + n,
        lastFocusedAt: 500 + n
      }
    ]
    session.tabGroups![ws] = [
      { id: groupId, worktreeId: ws, activeTabId: termId, tabOrder: [termId] }
    ]
    session.tabGroupLayouts![ws] = { type: 'leaf', groupId }
    session.activeGroupIdByWorktree![ws] = groupId
    session.activeTabIdByWorktree![ws] = termId
  }
  return session
}

function makeFakeStore(initialSessions: Map<ExecutionHostId, WorkspaceSessionState>) {
  const sessions = new Map(initialSessions)
  const ptyBindingGenerations = new Map<string, number>()
  const heldByHost = new Map<ExecutionHostId, PartitionHeldLayout>()
  const writeListeners = new Set<
    (
      hostId: ExecutionHostId | null,
      workspaces?: ReadonlySet<string>,
      refs?: ReadonlySet<string>
    ) => void
  >()
  const opListeners = new Set<(hostIds: readonly ExecutionHostId[] | null) => void>()

  const store = {
    getWorkspaceSession: (hostId?: ExecutionHostId | null) =>
      sessions.get(hostId ?? LOCAL_EXECUTION_HOST_ID) ?? getDefaultWorkspaceSession(),
    getWorkspaceSessionHostIds: (): ExecutionHostId[] => [...sessions.keys()],
    getPtyBindingGeneration: (hostId: ExecutionHostId, leaf: string) =>
      ptyBindingGenerationOf({ ptyBindingGenerations }, hostId, leaf),
    getPtyBindingGenerations: (hostId: ExecutionHostId) =>
      ptyBindingGenerationsForHost({ ptyBindingGenerations }, hostId),
    getPtyBindingGenerationVersion: () => ptyBindingGenerationVersion({ ptyBindingGenerations }),
    getHeldLayouts: (hostId: ExecutionHostId) => heldByHost.get(hostId) ?? {},
    onWorkspaceSessionWritten: (
      listener: (
        hostId: ExecutionHostId | null,
        workspaces?: ReadonlySet<string>,
        refs?: ReadonlySet<string>
      ) => void
    ) => {
      writeListeners.add(listener)
      return () => writeListeners.delete(listener)
    },
    onWorkspaceSessionOperationEnded: (
      listener: (hostIds: readonly ExecutionHostId[] | null) => void
    ) => {
      opListeners.add(listener)
      return () => opListeners.delete(listener)
    },
    onStateWritten: () => () => {},
    removeWorkspaceSessionHost: (hostId: ExecutionHostId) => {
      sessions.delete(hostId)
      heldByHost.delete(hostId)
      writeListeners.forEach((listener) => listener(hostId))
      opListeners.forEach((listener) => listener([hostId]))
    }
  }

  return {
    store,
    sessions,
    bumpGeneration: (hostId: ExecutionHostId, leaf: string) => {
      bumpPtyBindingGeneration({ ptyBindingGenerations }, hostId, leaf)
    },
    setHeld: (hostId: ExecutionHostId, next: PartitionHeldLayout, notify = true) => {
      heldByHost.set(hostId, next)
      if (notify) {
        writeListeners.forEach((listener) => listener(hostId))
        opListeners.forEach((listener) => listener([hostId]))
      }
    },
    commitSession: (
      hostId: ExecutionHostId,
      next: WorkspaceSessionState,
      workspaces?: ReadonlySet<string>,
      refs?: ReadonlySet<string>
    ) => {
      sessions.set(hostId, next)
      writeListeners.forEach((listener) => listener(hostId, workspaces, refs))
      opListeners.forEach((listener) => listener([hostId]))
    }
  }
}

function subscribeToCache(
  stream: WorkspaceLayoutStream,
  clientCache: Map<string, PublishedWorkspaceLayout>
): () => void {
  const sub = stream.subscribe((event: WorkspaceLayoutStreamEvent) => {
    if (event.type === 'records') {
      for (const change of event.workspaces) {
        const next = applyWorkspaceLayoutRecordChange(clientCache.get(change.key), change)
        if (next) {
          clientCache.set(change.key, next)
        } else {
          clientCache.delete(change.key)
        }
      }
    } else if (event.type === 'workspace') {
      clientCache.set(event.key, event.layout)
    } else {
      clientCache.delete(event.key)
    }
  })
  for (const entry of sub.snapshot) {
    clientCache.set(entry.key, entry.layout)
  }
  return sub.unsubscribe
}

const pickFacts = (loaded: NonNullable<ReturnType<WorkspaceLayoutStream['readPartition']>>) => ({
  tabLabels: loaded.facts.tabLabels,
  terminalRows: loaded.facts.terminalRows,
  scrollback: loaded.facts.scrollback,
  browserTabs: loaded.facts.browserTabs
})

function assertMatchesOracle(
  label: string,
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  store: ProjectionStore,
  actualRuntime: ReturnType<WorkspaceLayoutStream['readPartition']>,
  actualBase: ReturnType<typeof readSavedPartitionLayout>,
  clientStreamCache: ReadonlyMap<string, PublishedWorkspaceLayout>,
  projectionPublished: ReadonlyMap<string, { layout: PublishedWorkspaceLayout }>,
  homeHostId: (wsKey: string) => ExecutionHostId | null
): void {
  const expectedRuntime = loadWorkspaceLayoutWithoutReport(
    hostId,
    session,
    runtimeLayoutLoadContext(store, hostId)
  )
  const expectedBase = loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())

  const assertEqual = (label: string, actual: unknown, expected: unknown) =>
    expect(diffJsonValues(label, actual, expected)).toEqual([])
  expect(actualRuntime, `${label}: runtime partition present`).not.toBeNull()
  expect(
    diffStringOrder(
      `${label}.runtime.order`,
      Object.keys(actualRuntime!.layout.workspaces),
      Object.keys(expectedRuntime.layout.workspaces)
    )
  ).toBeNull()
  assertEqual(
    `${label}.runtime.workspaces`,
    actualRuntime!.layout.workspaces,
    expectedRuntime.layout.workspaces
  )
  assertEqual(
    `${label}.runtime.desktopView`,
    actualRuntime!.desktopView,
    expectedRuntime.desktopView
  )
  assertEqual(`${label}.runtime.facts`, pickFacts(actualRuntime!), pickFacts(expectedRuntime))
  expect(
    diffStringOrder(
      `${label}.base.order`,
      Object.keys(actualBase.layout.workspaces),
      Object.keys(expectedBase.layout.workspaces)
    )
  ).toBeNull()
  assertEqual(
    `${label}.base.workspaces`,
    actualBase.layout.workspaces,
    expectedBase.layout.workspaces
  )
  assertEqual(`${label}.base.desktopView`, actualBase.desktopView, expectedBase.desktopView)

  for (const [wsKey, ws] of Object.entries(expectedRuntime.layout.workspaces)) {
    if (homeHostId(wsKey) !== hostId) {
      continue
    }
    const expectedPub = publishWorkspaceLayout(ws, hostId)
    assertEqual(`${label}.stream[${wsKey}]`, clientStreamCache.get(wsKey), expectedPub)
    assertEqual(
      `${label}.projection[${wsKey}]`,
      projectionPublished.get(wsKey)?.layout,
      expectedPub
    )
  }
}

describe('consolidated single saved-partition cache + thin runtime overlay', () => {
  const makeStore = (
    session: WorkspaceSessionState,
    overrides: Partial<ProjectionStore> = {}
  ): ProjectionStore => ({
    getWorkspaceSession: () => session,
    getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
    getHeldLayouts: () => ({}),
    ...overrides
  })

  const originalOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]

  afterEach(() => {
    ownerSwitch.main = true
    if (originalOracle === undefined) {
      delete process.env[LAYOUT_CACHE_ORACLE_ENV]
    } else {
      process.env[LAYOUT_CACHE_ORACLE_ENV] = originalOracle
    }
  })

  it('matches full recompute across all read paths, scoped writes, pty generations, held views, transient tabs, host removal, and profile switch with 1 startup load', async () => {
    const runtimeHostId = toRuntimeExecutionHostId('env-remote-1')
    let activeRig = makeFakeStore(
      new Map<ExecutionHostId, WorkspaceSessionState>([
        [LOCAL_EXECUTION_HOST_ID, buildSession(24)],
        [runtimeHostId, buildSession(4, 'remote::')]
      ])
    )
    const homeHostId = (wsKey: string): ExecutionHostId | null =>
      wsKey.startsWith('remote::') ? runtimeHostId : LOCAL_EXECUTION_HOST_ID

    const stream = new WorkspaceLayoutStream({
      store: () => activeRig.store,
      homeHostId,
      liveTitle: () => null,
      paneStartFact: () => null
    })
    const projection = new WorkspaceLayoutProjection({ store: () => activeRig.store, homeHostId })
    const index = new TerminalSurfaceIndex({
      reads: () => stream,
      hostIds: () => activeRig.store.getWorkspaceSessionHostIds(),
      homeHostId,
      savedSession: (hostId) => activeRig.sessions.get(executionHostOfPartition(hostId)) ?? null,
      cacheOwner: () => activeRig.store,
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })

    const wholeSpy = vi.spyOn(partitionReload, 'loadWholePartition')
    try {
      const preChat = loadChatTabLayout(
        LOCAL_EXECUTION_HOST_ID,
        activeRig.sessions.get(LOCAL_EXECUTION_HOST_ID)!,
        key(0),
        activeRig.store
      ).loaded
      expect(stream.readPartition(LOCAL_EXECUTION_HOST_ID)).toBe(preChat)
      expect(index.sessionTabsOf(key(0))).toEqual(
        projectSessionTabs(
          key(0),
          preChat.layout.workspaces[key(0)]!,
          preChat.desktopView,
          preChat.facts,
          false
        )
      )
      expect(wholeSpy).toHaveBeenCalledTimes(1)

      const clientCache = new Map<string, PublishedWorkspaceLayout>()
      const unsub = subscribeToCache(stream, clientCache)
      expect(wholeSpy).toHaveBeenCalledTimes(2) // 1 local + 1 remote

      const verifyAll = async (
        label: string,
        hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
      ) => {
        await stream.replyAfterCommit(async () => ({}))
        const session = activeRig.sessions.get(hostId)!
        const actualRuntime = stream.readPartition(hostId)
        const actualBase = readSavedPartitionLayout(hostId, session, activeRig.store)
        assertMatchesOracle(
          label,
          hostId,
          session,
          activeRig.store,
          actualRuntime,
          actualBase,
          clientCache,
          projection.project(),
          homeHostId
        )
        const expectedBase = loadWorkspaceLayoutWithoutReport(
          hostId,
          session,
          nameBasedLoadContext()
        )
        for (const wsKey of Object.keys(expectedBase.layout.workspaces).slice(0, 6)) {
          if (homeHostId(wsKey) === hostId) {
            expect(index.sessionTabsOf(wsKey)).toEqual(
              projectSessionTabs(
                wsKey,
                expectedBase.layout.workspaces[wsKey]!,
                expectedBase.desktopView,
                expectedBase.facts,
                false
              )
            )
          }
        }
        const unwatched = projection.loaded(hostId, false)
        expect(
          diffJsonValues(
            `${label}.unwatched`,
            unwatched?.layout.workspaces,
            actualRuntime?.layout.workspaces
          )
        ).toEqual([])
      }

      await verifyAll('initial-subscribe')

      // 1. Scoped write + PTY binding + generation bump on ws 2.
      const split = applyCommandToSession(
        LOCAL_EXECUTION_HOST_ID,
        activeRig.sessions.get(LOCAL_EXECUTION_HOST_ID)!,
        {
          type: 'splitPane',
          workspace: key(2),
          tabId: 't2',
          leafId: leafId(3),
          newLeafId: leafId(500),
          direction: 'vertical'
        }
      )
      activeRig.commitSession(LOCAL_EXECUTION_HOST_ID, split.session!, split.workspaces)
      const bound = applyPtyBinding(
        {
          worktreeId: key(2),
          tabId: 't2',
          leafId: leafId(500),
          ptyId: 'pty-bound-500',
          incarnationId: 'inc-500'
        },
        activeRig.sessions.get(LOCAL_EXECUTION_HOST_ID)!,
        key(2),
        `t2:${leafId(500)}`
      )
      activeRig.bumpGeneration(LOCAL_EXECUTION_HOST_ID, leafId(500))
      activeRig.commitSession(LOCAL_EXECUTION_HOST_ID, bound.session, bound.workspaces)
      await verifyAll('after-split-bind-generation')
      expect(wholeSpy).toHaveBeenCalledTimes(2)
      expect(
        stream.readPartition(LOCAL_EXECUTION_HOST_ID)?.layout.workspaces[key(2)]?.leaves?.[
          leafId(500)
        ]?.ptyGeneration
      ).toBe(1)
      expect(
        readSavedPartitionLayout(
          LOCAL_EXECUTION_HOST_ID,
          activeRig.sessions.get(LOCAL_EXECUTION_HOST_ID)!,
          activeRig.store
        ).layout.workspaces[key(2)]?.leaves?.[leafId(500)]?.ptyGeneration
      ).toBeUndefined()

      // 2. Generation bump without session write (in-memory respawn/rollback).
      activeRig.bumpGeneration(LOCAL_EXECUTION_HOST_ID, leafId(500))
      activeRig.commitSession(
        LOCAL_EXECUTION_HOST_ID,
        activeRig.sessions.get(LOCAL_EXECUTION_HOST_ID)!,
        new Set([key(2)])
      )
      await verifyAll('after-second-generation-bump')
      expect(
        stream.readPartition(LOCAL_EXECUTION_HOST_ID)?.layout.workspaces[key(2)]?.leaves?.[
          leafId(500)
        ]?.ptyGeneration
      ).toBe(2)

      // 3. Close the bumped pane: zero stale generation may leak in ws 2.
      const closedPane = applyCommandToSession(
        LOCAL_EXECUTION_HOST_ID,
        activeRig.sessions.get(LOCAL_EXECUTION_HOST_ID)!,
        { type: 'closePane', workspace: key(2), tabId: 't2', leafId: leafId(500) }
      )
      activeRig.commitSession(LOCAL_EXECUTION_HOST_ID, closedPane.session!, closedPane.workspaces)
      await verifyAll('after-close-bumped-pane')
      expect(
        stream.readPartition(LOCAL_EXECUTION_HOST_ID)?.layout.workspaces[key(2)]?.leaves?.[
          leafId(500)
        ]
      ).toBeUndefined()

      // 4. Held views: diff view, check-details owner-scope rewrite, split empty group, and lone empty-group workspace.
      const checkView: LayoutEditorView = {
        view: { mode: 'check-details' },
        file: {
          filePath: `${key(4)}::check-details::run-1`,
          relativePath: 'check',
          language: 'plaintext',
          runtimeEnvironmentId: 'env-remote-1'
        }
      }
      const diffView: LayoutEditorView = {
        view: { mode: 'diff', diffSource: 'unstaged' },
        file: { filePath: '/overlay/w4/app.ts', relativePath: 'app.ts', language: 'typescript' }
      }
      const prevLocal = activeRig.sessions.get(LOCAL_EXECUTION_HOST_ID)!
      const withTransientAndCheck: WorkspaceSessionState = {
        ...prevLocal,
        unifiedTabs: {
          ...prevLocal.unifiedTabs,
          [key(4)]: [
            ...prevLocal.unifiedTabs![key(4)]!,
            makeTab('diff-held', key(4), 'g4', 'diff', '/overlay/w4/app.ts', 'app.ts', 1, 901),
            makeTab(
              'diff-unviewed',
              key(4),
              'g4',
              'diff',
              '/overlay/w4/stale.ts',
              'stale.ts',
              2,
              902
            ),
            makeTab(
              'check-held',
              key(4),
              'g4',
              'check-details',
              `${key(4)}::check-details::run-1`,
              'CI Check',
              3,
              903
            )
          ]
        },
        tabGroups: {
          ...prevLocal.tabGroups,
          [key(4)]: [
            {
              id: 'g4',
              worktreeId: key(4),
              activeTabId: 't4',
              tabOrder: ['t4', 'diff-held', 'diff-unviewed', 'check-held']
            }
          ]
        }
      }
      const loneKey = 'repo-1::/overlay/lone-empty'
      activeRig.setHeld(
        LOCAL_EXECUTION_HOST_ID,
        {
          [key(4)]: {
            views: { 'diff-held': diffView, 'check-held': checkView },
            emptyGroups: [
              {
                groupId: 'g4-empty',
                split: { besideGroupId: 'g4', direction: 'right', ratio: 0.5 }
              }
            ]
          },
          [loneKey]: { emptyGroups: [{ groupId: 'g-lone' }] }
        },
        false
      )
      activeRig.commitSession(LOCAL_EXECUTION_HOST_ID, withTransientAndCheck, new Set([key(4)]))
      await verifyAll('after-held-views-check-details-and-empty-groups')
      expect(wholeSpy).toHaveBeenCalledTimes(2)
      expect(
        stream
          .readPartition(LOCAL_EXECUTION_HOST_ID)
          ?.layout.workspaces[key(4)]?.tabs.find((tab) => tab.id === 'check-held')?.entityId
      ).toContain('@')
      expect(
        readSavedPartitionLayout(
          LOCAL_EXECUTION_HOST_ID,
          withTransientAndCheck,
          activeRig.store
        ).layout.workspaces[key(4)]?.tabs.find((tab) => tab.id === 'check-held')?.entityId
      ).toBe(`${key(4)}::check-details::run-1`)
      expect(clientCache.has(loneKey)).toBe(true)

      // 5. Clear held views: diff-held and check-held become unviewed transient tabs and are pruned; lone empty group vanishes.
      activeRig.setHeld(LOCAL_EXECUTION_HOST_ID, {})
      await verifyAll('after-clearing-held-views')
      expect(clientCache.has(loneKey)).toBe(false)
      expect(
        stream
          .readPartition(LOCAL_EXECUTION_HOST_ID)
          ?.layout.workspaces[key(4)]?.tabs.some((t) => t.id === 'diff-held')
      ).toBe(false)

      // 6. Environment cleanup (host removal via reconcileOrphanedRuntimeSessions).
      expect(reconcileOrphanedRuntimeSessions(activeRig.store, new Set())).toEqual([runtimeHostId])
      await verifyAll('after-runtime-host-removal')
      expect(clientCache.has(`remote::${key(0)}`)).toBe(false)

      // 7. Profile switch (brand new store instance): old store's partitions and overlays cannot leak.
      unsub()
      clientCache.clear()
      const nextProfileSession = buildSession(5, 'profile2::')
      activeRig = makeFakeStore(new Map([[LOCAL_EXECUTION_HOST_ID, nextProfileSession]]))
      const unsub2 = subscribeToCache(stream, clientCache)
      await verifyAll('after-profile-switch')
      expect(
        diffStringSets(
          'profile2.keys',
          clientCache.keys(),
          Object.keys(nextProfileSession.tabsByWorktree)
        )
      ).toBeNull()
      unsub2()
    } finally {
      wholeSpy.mockRestore()
    }
  })

  it('does not attach ptyGeneration to reminted duplicate leaves and handles orphan browsers when transient tabs are pruned', () => {
    const base = buildSession(2)
    const dupSession: WorkspaceSessionState = {
      ...base,
      terminalLayoutsByTabId: {
        ...base.terminalLayoutsByTabId,
        t1: {
          root: { type: 'leaf', leafId: leafId(1) },
          activeLeafId: leafId(1),
          expandedLeafId: null,
          ptyIdsByLeafId: { [leafId(1)]: 'pty-dup' }
        }
      },
      unifiedTabs: {
        ...base.unifiedTabs,
        [key(0)]: [
          ...base.unifiedTabs![key(0)]!,
          makeTab('transient-only-in-g0b', key(0), 'g0b', 'diff', 'diff::only.ts', 'only.ts', 1)
        ]
      },
      tabGroups: {
        ...base.tabGroups,
        [key(0)]: [
          { id: 'g0', worktreeId: key(0), activeTabId: 't0', tabOrder: ['t0'] },
          {
            id: 'g0b',
            worktreeId: key(0),
            activeTabId: 'transient-only-in-g0b',
            tabOrder: ['transient-only-in-g0b']
          }
        ]
      },
      activeGroupIdByWorktree: { ...base.activeGroupIdByWorktree, [key(0)]: 'g0b' },
      browserTabsByWorktree: {
        [key(0)]: [
          {
            id: 'orphan-b-1',
            worktreeId: key(0),
            url: 'https://example.com',
            title: 'Orphan',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 400
          }
        ]
      }
    }
    const store = makeStore(dupSession, {
      getPtyBindingGeneration: () => 5,
      getPtyBindingGenerationVersion: () => 1
    })
    const projection = new WorkspaceLayoutProjection({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID
    })
    const actual = projection.loaded(LOCAL_EXECUTION_HOST_ID, true)!
    const expected = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      dupSession,
      runtimeLayoutLoadContext(store, LOCAL_EXECUTION_HOST_ID)
    )
    expect(
      diffJsonValues(
        'remint+orphan.workspaces',
        actual.layout.workspaces,
        expected.layout.workspaces
      )
    ).toEqual([])
    expect(
      diffJsonValues('remint+orphan.desktopView', actual.desktopView, expected.desktopView)
    ).toEqual([])
    expect(actual.layout.workspaces[key(0)]?.leaves?.[leafId(1)]?.ptyGeneration).toBe(5)
    const t1Tab = actual.layout.workspaces[key(1)]?.tabs[0]
    if (t1Tab?.kind === 'terminal' && t1Tab.panes.root?.type === 'leaf') {
      expect(
        actual.layout.workspaces[key(1)]?.leaves?.[t1Tab.panes.root.leafId]?.ptyGeneration
      ).toBeUndefined()
    }
    expect(actual.layout.workspaces[key(0)]?.groups.map((g) => g.id)).toEqual(['g0'])
  })

  it('keeps switch-off behavior unchanged when ORCA_LAYOUT_OWNER_IS_MAIN is false', () => {
    ownerSwitch.main = false
    const session = buildSession(4)
    const store = makeStore(session, {
      getPtyBindingGeneration: () => 9,
      getPtyBindingGenerationVersion: () => 3,
      getHeldLayouts: () => ({ [key(0)]: { emptyGroups: [{ groupId: 'g-empty' }] } })
    })
    const projection = new WorkspaceLayoutProjection({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID
    })
    const unwatched1 = projection.loaded(LOCAL_EXECUTION_HOST_ID, false)!
    const unwatched2 = projection.loaded(LOCAL_EXECUTION_HOST_ID, false)!
    expect(unwatched2).not.toBe(unwatched1)
    expect(unwatched1.layout.workspaces[key(0)]?.leaves?.[leafId(1)]?.ptyGeneration).toBeUndefined()
    expect(unwatched1.layout.workspaces[key(0)]?.groups.map((g) => g.id)).toEqual(['g0'])
  })

  it('drops cached runtime-environment partitions on retireRemovedRuntimeEnvironment and falls back cleanly on legacy surface tombstones', async () => {
    const envId = 'env-retire-1'
    const remoteHostId = toRuntimeExecutionHostId(envId)
    const remoteSession = buildSession(3, 'retire::')
    const remoteWs = `retire::${key(0)}`
    const rig = makeFakeStore(
      new Map<ExecutionHostId, WorkspaceSessionState>([
        [LOCAL_EXECUTION_HOST_ID, buildSession(2)],
        [remoteHostId, remoteSession]
      ])
    )
    const retiredStore = {
      ...rig.store,
      getRemoteLayoutSnapshot: () => undefined,
      setRemoteLayoutSnapshot: () => {},
      getRemoteLayoutSnapshotWorkspace: () => undefined,
      setRemoteLayoutSnapshotWorkspace: () => {},
      setHostRepoCatalogSnapshot: () => {}
    }
    const firstRead = readSavedPartitionLayout(remoteHostId, remoteSession, retiredStore)
    await retireRemovedRuntimeEnvironment(envId, () => {}, retiredStore)
    const nextRemote: WorkspaceSessionState = {
      ...remoteSession,
      activeGroupIdByWorktree: { ...remoteSession.activeGroupIdByWorktree, [remoteWs]: 'alt-group' }
    }
    const afterRetire = readSavedPartitionLayout(remoteHostId, nextRemote, retiredStore)
    expect(afterRetire.layout.workspaces[`retire::${key(1)}`]).not.toBe(
      firstRead.layout.workspaces[`retire::${key(1)}`]
    )

    const base = buildSession(2)
    const withTombstone: WorkspaceSessionState = {
      ...base,
      terminalSurfaceTombstonesByPaneKey: {
        [`t0:${leafId(1)}`]: {
          worktreeId: key(0),
          parentTabId: 't0',
          leafId: leafId(1),
          ptyId: 'pty-0',
          incarnationId: 'inc-tombstone',
          retiredAt: 1_700_000_000_000
        }
      }
    }
    const tombstoneStore = makeStore(withTombstone, {
      getPtyBindingGeneration: (_hostId, leaf) =>
        leaf === leafId(1) ? 4 : leaf === leafId(2) ? 7 : undefined,
      getPtyBindingGenerationVersion: () => 2,
      getHeldLayouts: () => ({
        [key(1)]: {
          emptyGroups: [{ groupId: 'g1-empty', split: { besideGroupId: 'g1', direction: 'right' } }]
        }
      })
    })
    const projection = new WorkspaceLayoutProjection({
      store: () => tombstoneStore,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID
    })
    const actual = projection.loaded(LOCAL_EXECUTION_HOST_ID, true)!
    const expected = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      withTombstone,
      runtimeLayoutLoadContext(tombstoneStore, LOCAL_EXECUTION_HOST_ID)
    )
    expect(
      diffJsonValues('tombstone.workspaces', actual.layout.workspaces, expected.layout.workspaces)
    ).toEqual([])
    expect(
      diffJsonValues('tombstone.desktopView', actual.desktopView, expected.desktopView)
    ).toEqual([])
  })

  it('catches overlay drift with ORCA_LAYOUT_CACHE_ORACLE=1 on watched WorkspaceLayoutProjection', async () => {
    vi.resetModules()
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    const { WorkspaceLayoutProjection: OracleProjection } =
      await import('./workspace-layout-projection')
    const session = buildSession(3)
    const store = makeStore(session, {
      getPtyBindingGeneration: (_hostId, leaf) => (leaf === leafId(1) ? 11 : undefined),
      getPtyBindingGenerations: () => new Map(),
      getPtyBindingGenerationVersion: () => 1
    })
    const projection = new OracleProjection({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID
    })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      let caught: unknown
      try {
        projection.project()
      } catch (error) {
        caught = error
      }
      expect(isLayoutCacheOracleError(caught)).toBe(true)
      expect(String(caught)).toContain('ptyGeneration')
    } finally {
      consoleError.mockRestore()
    }
  })
})
