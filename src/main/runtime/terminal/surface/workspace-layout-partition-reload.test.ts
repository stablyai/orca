// Reloading only the written workspaces must give what a whole-partition load gives, or main publishes stale layout.

import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  applyCommandToSession,
  admitPaneToSession
} from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { applyPtyBinding } from '../../../persistence/loading-store/terminal-bindings/pty-binding-session-update'
import {
  heldLayoutLoadContext,
  type PartitionHeldLayout
} from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import * as WorkspaceLayoutLoad from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import * as WorkspaceLayoutLoadReport from '../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { publishWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  fleet,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { tieWorkspaces } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { hasPendingSessionPatchDeltaFor } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { loadWholePartition, reloadWorkspaces } from './workspace-layout-partition-reload'
import { WorkspaceLayoutStream } from './workspace-layout-stream'
import { rebaseWorkspaceSessionTerminalMembership } from './workspace-session-terminal-membership-authority'
import type { MembershipRewrites } from './workspace-session-membership-rewrites'
import {
  MAX_PARTIAL_RELOAD_DELTA_CHAIN,
  partialReloadDeltaLogSize,
  partialReloadKeysBetween
} from './workspace-layout-partition-merge'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const CASES: [string, LayoutCommand][] = [
  ['a rename', { type: 'renameTab', workspace: key(3), tabId: 't3', kind: 'custom', title: 'x' }],
  [
    'a split in a workspace sharing a row',
    { type: 'splitPane', workspace: key(22), tabId: 't22', leafId: leaf(22), direction: 'vertical' }
  ],
  ['a tab close', { type: 'closeTabs', workspace: key(5), tabIds: ['t5'] }],
  [
    'the first tab of a new workspace',
    { type: 'createTerminalTab', workspace: key(40), tabId: 'n1', leafId: leaf(800) }
  ],
  [
    'a new tab in a workspace sharing a pane id',
    { type: 'createTerminalTab', workspace: key(21), tabId: 'n2', leafId: leaf(801) }
  ]
]

function whole(session: WorkspaceSessionState) {
  return loadWholePartition(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
}

describe('a partial partition reload', () => {
  it.each(CASES)('after %s matches a whole load', (_case, command) => {
    const before = fleet()
    const previous = whole(before)
    const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, before, command)
    expect(change.session).not.toBeNull()
    const after = change.session!

    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      previous,
      after,
      new Set(change.workspaces ?? []),
      nameBasedLoadContext()
    )
    const expected = whole(after).loaded

    expect(reloaded).not.toBeNull()
    const loaded = reloaded!.load.loaded
    expect(Object.keys(loaded.layout.workspaces)).toEqual(Object.keys(expected.layout.workspaces))
    expect(loaded.layout.workspaces).toEqual(expected.layout.workspaces)
    expect(loaded.desktopView).toEqual(expected.desktopView)
    // Slices leave out partition-wide facts, which partition readers never use.
    const { tabLabels, terminalRows, scrollback, browserTabs } = expected.facts
    expect(loaded.facts).toMatchObject({ tabLabels, terminalRows, scrollback, browserTabs })
  })
})

it('leaves the previous load’s partition order as it was when a reload falls back to a whole load', () => {
  const session = fleet()
  const load = loadWholePartition(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
  const rank = load.refs!.rank
  const order = [...rank]
  // A new workspace listed first reorders the partition; an empty held chooser key makes the reload bail.
  const next = {
    ...session,
    openFilesByWorktree: { [key(50)]: [], ...session.openFilesByWorktree }
  }
  const reloaded = reloadWorkspaces(
    LOCAL_EXECUTION_HOST_ID,
    load,
    next,
    new Set([key(50), 'held-chooser-workspace']),
    { ...nameBasedLoadContext(), emptyGroupKeys: () => ['held-chooser-workspace'] }
  )
  expect(reloaded).toBeNull()
  expect(load.refs!.rank).toBe(rank)
  expect([...load.refs!.rank]).toEqual(order)
})

it('matches a whole load across a multi-command sequence and preserves subsumed-row active tab redirection', () => {
  let session = fleet()
  // Seed partition-wide view and record maps plus a subsumed duplicate row redirected in activeTabIdByWorktree.
  const canonicalRow = session.tabsByWorktree[key(1)]![0]!
  const canonicalPty =
    session.terminalLayoutsByTabId[canonicalRow.id]!.ptyIdsByLeafId?.[leaf(1)] ?? 'pty-subsumed'
  session = {
    ...session,
    tabsByWorktree: {
      ...session.tabsByWorktree,
      [key(1)]: [
        ...session.tabsByWorktree[key(1)]!,
        { ...canonicalRow, id: 'stale-row-1', ptyId: canonicalPty }
      ]
    },
    terminalLayoutsByTabId: {
      ...session.terminalLayoutsByTabId,
      [canonicalRow.id]: {
        ...session.terminalLayoutsByTabId[canonicalRow.id]!,
        ptyIdsByLeafId: { [leaf(1)]: canonicalPty }
      },
      'stale-row-1': {
        root: { type: 'leaf', leafId: leaf(900) },
        activeLeafId: leaf(900),
        expandedLeafId: null,
        ptyIdsByLeafId: { [leaf(900)]: canonicalPty }
      }
    },
    activeTabId: 'stale-row-1',
    activeTabIdByWorktree: { [key(1)]: 'stale-row-1', [key(3)]: 't3' },
    activeFileIdByWorktree: { [key(1)]: null, [key(3)]: null },
    lastVisitedAtByWorktreeId: { [key(1)]: 100, [key(3)]: 200 },
    defaultTerminalTabsAppliedByWorktreeId: { [key(1)]: true, [key(3)]: true }
  }
  let current = whole(session)
  const sequence: LayoutCommand[] = [
    {
      type: 'splitPane',
      workspace: key(3),
      tabId: 't3',
      leafId: leaf(3),
      newLeafId: leaf(950),
      direction: 'vertical'
    },
    { type: 'renameTab', workspace: key(3), tabId: 't3', kind: 'custom', title: 'Renamed' },
    { type: 'closePane', workspace: key(3), tabId: 't3', leafId: leaf(950) },
    { type: 'createTerminalTab', workspace: key(4), tabId: 't4-new', leafId: leaf(951) }
  ]
  for (const command of sequence) {
    const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command)
    expect(change.session).not.toBeNull()
    session = change.session!
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      current,
      session,
      new Set(change.workspaces ?? []),
      nameBasedLoadContext()
    )
    expect(reloaded).not.toBeNull()
    current = reloaded!.load
    const expected = whole(session).loaded
    expect(Object.keys(current.loaded.layout.workspaces)).toEqual(
      Object.keys(expected.layout.workspaces)
    )
    expect(current.loaded.layout.workspaces).toEqual(expected.layout.workspaces)
    expect(current.loaded.desktopView).toEqual(expected.desktopView)
    expect(current.loaded.desktopView.activeTabId).toBe(canonicalRow.id)
    expect(current.loaded.desktopView.activeTabIdByWorktree?.[key(1)]).toBe(canonicalRow.id)
  }
})

it('keeps partial reload and session patch delta chains bounded after writes past the cap', () => {
  let session = fleet()
  let current = whole(session)
  const sessions: WorkspaceSessionState[] = [session]
  const loads = [current.loaded]
  const totalSteps = MAX_PARTIAL_RELOAD_DELTA_CHAIN + 16

  for (let step = 1; step <= totalSteps; step++) {
    const idx = step % 12
    const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'renameTab',
      workspace: key(idx),
      tabId: `t${idx}`,
      kind: 'custom',
      title: `Step ${step}`
    })
    expect(change.session).not.toBeNull()
    session = change.session!
    sessions.push(session)
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      current,
      session,
      new Set(change.workspaces ?? []),
      nameBasedLoadContext()
    )
    expect(reloaded).not.toBeNull()
    current = reloaded!.load
    loads.push(current.loaded)
  }

  const latestLoad = loads[totalSteps]!
  expect(partialReloadDeltaLogSize(latestLoad)).toBe(MAX_PARTIAL_RELOAD_DELTA_CHAIN)
  expect(partialReloadKeysBetween(loads[0]!, latestLoad)).toBeNull()
  expect(
    partialReloadKeysBetween(loads[totalSteps - MAX_PARTIAL_RELOAD_DELTA_CHAIN - 1]!, latestLoad)
  ).toBeNull()
  const recentKeys = partialReloadKeysBetween(
    loads[totalSteps - MAX_PARTIAL_RELOAD_DELTA_CHAIN]!,
    latestLoad
  )
  expect(recentKeys).not.toBeNull()
  expect(recentKeys!.size).toBe(Math.min(12, MAX_PARTIAL_RELOAD_DELTA_CHAIN))

  // Single-slot pending session patch delta never retains earlier sessions, and clears once consumed.
  const latestSession = sessions[totalSteps]!
  for (let i = 0; i < totalSteps; i++) {
    expect(hasPendingSessionPatchDeltaFor(sessions[i]!)).toBe(false)
  }
  expect(hasPendingSessionPatchDeltaFor(latestSession)).toBe(true)
  expect(
    tieWorkspaces([latestSession], [key(totalSteps % 12)], [], LOCAL_EXECUTION_HOST_ID)
  ).not.toBeNull()
  expect(hasPendingSessionPatchDeltaFor(latestSession)).toBe(false)
  // Two consecutive commands overwrite the single slot without chaining.
  const step41 = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, latestSession, {
    type: 'renameTab',
    workspace: key(3),
    tabId: 't3',
    kind: 'custom',
    title: 'Step 41'
  }).session!
  expect(hasPendingSessionPatchDeltaFor(step41)).toBe(true)
  const step42 = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, step41, {
    type: 'renameTab',
    workspace: key(4),
    tabId: 't4',
    kind: 'custom',
    title: 'Step 42'
  }).session!
  expect(hasPendingSessionPatchDeltaFor(step41)).toBe(false)
  expect(hasPendingSessionPatchDeltaFor(step42)).toBe(true)
  expect(tieWorkspaces([step42], [key(4)], [], LOCAL_EXECUTION_HOST_ID)).not.toBeNull()
  expect(hasPendingSessionPatchDeltaFor(step42)).toBe(false)
})

describe('direct commit projection and deferred partition merge', () => {
  it('projects clean sliced commands without calling loadWorkspaceLayoutParts and matches a whole load with ptyGenerationOf', () => {
    let session = fleet()
    let current = whole(session)
    const context = {
      ...nameBasedLoadContext(),
      ptyGenerationOf: (leafId: string) =>
        leafId === leaf(2) || leafId === leaf(980) ? 7 : undefined
    }
    const commands: LayoutCommand[] = [
      {
        type: 'createTerminalTab',
        workspace: key(2),
        tabId: 't2-direct',
        leafId: leaf(980)
      },
      {
        type: 'splitPane',
        workspace: key(2),
        tabId: 't2-direct',
        leafId: leaf(980),
        newLeafId: leaf(981),
        direction: 'vertical'
      },
      {
        type: 'renameTab',
        workspace: key(2),
        tabId: 't2-direct',
        kind: 'custom',
        title: 'Direct Tab'
      },
      {
        type: 'renamePane',
        workspace: key(2),
        tabId: 't2-direct',
        leafId: leaf(981),
        title: 'Right Pane'
      },
      {
        type: 'setPaneGrid',
        workspace: key(2),
        tabId: 't2-direct',
        leafId: leaf(980),
        grid: { cols: 120, rows: 35 }
      },
      {
        type: 'closePane',
        workspace: key(2),
        tabId: 't2-direct',
        leafId: leaf(981)
      },
      {
        type: 'closeTabs',
        workspace: key(2),
        tabIds: ['t2-direct'],
        recordClose: 'user'
      }
    ]

    for (const command of commands) {
      const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command)
      expect(change.session).not.toBeNull()
      session = change.session!
      const spy = vi.spyOn(WorkspaceLayoutLoad, 'loadWorkspaceLayoutParts')
      const reloaded = reloadWorkspaces(
        LOCAL_EXECUTION_HOST_ID,
        current,
        session,
        new Set(change.workspaces ?? []),
        context
      )
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
      expect(reloaded).not.toBeNull()
      // Before materializing loaded, returned workspaces match published output of a whole load.
      const expected = loadWholePartition(LOCAL_EXECUTION_HOST_ID, session, context).loaded
      for (const wsKey of reloaded!.keys) {
        expect(
          publishWorkspaceLayout(reloaded!.workspaces.get(wsKey)!, LOCAL_EXECUTION_HOST_ID)
        ).toEqual(
          publishWorkspaceLayout(expected.layout.workspaces[wsKey]!, LOCAL_EXECUTION_HOST_ID)
        )
      }
      current = reloaded!.load
      expect(Object.keys(current.loaded.layout.workspaces)).toEqual(
        Object.keys(expected.layout.workspaces)
      )
      expect(current.loaded.layout.workspaces).toEqual(expected.layout.workspaces)
      expect(current.loaded.desktopView).toEqual(expected.desktopView)
      const { tabLabels, terminalRows, scrollback, browserTabs } = expected.facts
      expect(current.loaded.facts).toMatchObject({
        tabLabels,
        terminalRows,
        scrollback,
        browserTabs
      })
    }
  })

  it('coalesces multiple unmaterialized partial reloads without leaking intermediate rows or leaves', () => {
    let session = fleet()
    let current = whole(session)
    const baseLoaded = current.loaded

    // 1. Admit new tab (do NOT access current.loaded yet)
    const created = admitPaneToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'createTerminalTab',
      workspace: key(2),
      tabId: 't2-ephemeral',
      leafId: leaf(990)
    })
    session = created.session!
    current = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      current,
      session,
      new Set(created.workspaces ?? []),
      nameBasedLoadContext()
    )!.load

    // 2. Bind PTY on ephemeral tab (still unmaterialized)
    const bound = applyPtyBinding(
      {
        worktreeId: key(2),
        tabId: 't2-ephemeral',
        leafId: leaf(990),
        ptyId: 'pty-ephemeral',
        incarnationId: 'inc-eph'
      },
      session,
      key(2),
      `t2-ephemeral:${leaf(990)}`
    )
    session = bound.session
    current = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      current,
      session,
      bound.workspaces,
      nameBasedLoadContext()
    )!.load

    // 3. Close the ephemeral tab before ever reading current.loaded
    const closed = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'closeTabs',
      workspace: key(2),
      tabIds: ['t2-ephemeral']
    })
    session = closed.session!
    current = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      current,
      session,
      new Set(closed.workspaces ?? []),
      nameBasedLoadContext()
    )!.load

    // Materialize once: must match a fresh whole load and carry no stale ephemeral pane/row entries.
    const materialized = current.loaded
    const expected = whole(session).loaded
    expect(partialReloadKeysBetween(baseLoaded, materialized)).toEqual(new Set([key(2)]))
    expect(materialized.layout.workspaces).toEqual(expected.layout.workspaces)
    expect(materialized.desktopView).toEqual(expected.desktopView)
    expect(materialized.desktopView.panes['t2-ephemeral']).toBeUndefined()
    expect(materialized.facts.terminalRows['t2-ephemeral']).toBeUndefined()
    const { tabLabels, terminalRows, scrollback, browserTabs } = expected.facts
    expect(materialized.facts).toMatchObject({ tabLabels, terminalRows, scrollback, browserTabs })
  })

  it('omits empty editorViews after closing the last held diff tab and when held views filter to empty', () => {
    let session = fleet()
    let held: PartitionHeldLayout = {}
    const loadContext = () => ({ ...nameBasedLoadContext(), ...heldLayoutLoadContext(held) })
    let current = loadWholePartition(LOCAL_EXECUTION_HOST_ID, session, loadContext())

    const diffView = {
      view: { mode: 'diff' as const, diffSource: 'unstaged' as const },
      file: {
        filePath: '/fleet/w2/app.ts',
        relativePath: 'app.ts',
        language: 'typescript'
      }
    }
    const opened = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'openEditorTab',
        workspace: key(2),
        tabId: 'diff-tab-1',
        fileId: '/fleet/w2/app.ts',
        contentType: 'diff',
        view: diffView
      },
      held
    )
    expect(opened.session).not.toBeNull()
    session = opened.session!
    held = opened.views ?? held
    const openSpy = vi.spyOn(WorkspaceLayoutLoad, 'loadWorkspaceLayoutParts')
    current = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      current,
      session,
      new Set(opened.workspaces ?? []),
      loadContext()
    )!.load
    expect(openSpy).not.toHaveBeenCalled()
    openSpy.mockRestore()
    expect(current.loaded.layout.workspaces[key(2)]!.editorViews).toBeDefined()

    // Case 1: closing the last diff tab leaves rawWs.editorViews empty and clears held[key(2)].
    const closed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      { type: 'closeTabs', workspace: key(2), tabIds: ['diff-tab-1'] },
      held
    )
    expect(closed.session).not.toBeNull()
    session = closed.session!
    held = closed.views ?? held
    const closeSpy = vi.spyOn(WorkspaceLayoutLoad, 'loadWorkspaceLayoutParts')
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      current,
      session,
      new Set(closed.workspaces ?? []),
      loadContext()
    )!
    expect(closeSpy).not.toHaveBeenCalled()
    closeSpy.mockRestore()
    const expected = loadWholePartition(LOCAL_EXECUTION_HOST_ID, session, loadContext()).loaded
    expect(reloaded.load.loaded.layout.workspaces[key(2)]!.editorViews).toBeUndefined()
    expect(reloaded.load.loaded.layout.workspaces).toEqual(expected.layout.workspaces)
    expect(reloaded.load.loaded.desktopView).toEqual(expected.desktopView)

    // Case 2: a held-views entry whose keys do not match any remaining tab filters to empty via loadEditorViews.
    const staleHeld: PartitionHeldLayout = { [key(2)]: { views: { 'removed-tab-id': diffView } } }
    const staleContext = () => ({
      ...nameBasedLoadContext(),
      ...heldLayoutLoadContext(staleHeld)
    })
    const renamed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      { type: 'renameTab', workspace: key(2), tabId: 't2', kind: 'custom', title: 'Renamed' },
      staleHeld
    )
    expect(renamed.session).not.toBeNull()
    const staleSpy = vi.spyOn(WorkspaceLayoutLoad, 'loadWorkspaceLayoutParts')
    const staleReloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      reloaded.load,
      renamed.session!,
      new Set(renamed.workspaces ?? []),
      // Supply the same held views object the command recorded (still holding only the stale tab id).
      { ...nameBasedLoadContext(), editorViewsOf: (ws) => staleHeld[ws]?.views }
    )!
    expect(staleSpy).not.toHaveBeenCalled()
    staleSpy.mockRestore()
    const staleExpected = loadWholePartition(
      LOCAL_EXECUTION_HOST_ID,
      renamed.session!,
      staleContext()
    ).loaded
    expect(staleReloaded.load.loaded.layout.workspaces[key(2)]!.editorViews).toBeUndefined()
    expect(staleReloaded.load.loaded.layout.workspaces).toEqual(staleExpected.layout.workspaces)
  })

  it('keeps partial reloads narrow when membership rebase only repairs activeTabIdByWorktree across many worktrees', () => {
    const base = fleet()
    const tabsByWorktree = { ...base.tabsByWorktree }
    const terminalLayoutsByTabId = { ...base.terminalLayoutsByTabId }
    const unifiedTabs = { ...base.unifiedTabs }
    const tabGroups = { ...base.tabGroups }
    const tabGroupLayouts = { ...base.tabGroupLayouts }
    const activeTabIdByWorktree: Record<string, string | null> = { ...base.activeTabIdByWorktree }
    for (let i = 100; i < 180; i++) {
      const ws = key(i)
      const tabId = `t${i}`
      const leafId = leaf(i)
      const groupId = `g${i}`
      tabsByWorktree[ws] = [
        {
          id: tabId,
          ptyId: null,
          worktreeId: ws,
          title: `Terminal ${i}`,
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: i
        }
      ]
      terminalLayoutsByTabId[tabId] = {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      }
      unifiedTabs[ws] = [
        {
          id: tabId,
          entityId: tabId,
          groupId,
          worktreeId: ws,
          contentType: 'terminal',
          label: `Terminal ${i}`,
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: i
        }
      ]
      tabGroups[ws] = [
        { id: groupId, worktreeId: ws, activeTabId: tabId, tabOrder: [tabId], recentTabIds: [] }
      ]
      tabGroupLayouts[ws] = { type: 'leaf', groupId }
      activeTabIdByWorktree[ws] = tabId
    }
    const prior: WorkspaceSessionState = {
      ...base,
      tabsByWorktree,
      terminalLayoutsByTabId,
      unifiedTabs,
      tabGroups,
      tabGroupLayouts,
      activeTabIdByWorktree,
      terminalTopologyRevisionByRepoId: { 'repo-1': 1 }
    }
    const previous = whole(prior)
    // Simulate a post-relaunch window save that omitted unvisited worktrees from activeTabIdByWorktree.
    const incoming: WorkspaceSessionState = {
      ...prior,
      activeTabIdByWorktree: { [key(100)]: 't100' }
    }
    const rewrites: MembershipRewrites = { worktreeIds: new Set(), tabIds: new Set(), whole: false }
    const rebased = rebaseWorkspaceSessionTerminalMembership(incoming, prior, rewrites)
    // Confirm the rebase actually ran and repaired omitted activeTabIdByWorktree entries.
    expect(rebased.activeTabIdByWorktree?.[key(150)]).toBe('t150')
    expect([...rewrites.worktreeIds]).toEqual([key(3)])
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      previous,
      rebased,
      new Set([key(100), ...rewrites.worktreeIds]),
      nameBasedLoadContext()
    )
    expect(reloaded).not.toBeNull()
    const expected = whole(rebased).loaded
    expect(reloaded!.load.loaded.layout.workspaces).toEqual(expected.layout.workspaces)
    expect(reloaded!.load.loaded.desktopView).toEqual(expected.desktopView)
  })

  it('skips stableJson serialization on initial subscribe, live-title updates, and workspace edits', async () => {
    const base = fleet()
    const targetPtyId = 'pty-t3-live'
    let session: WorkspaceSessionState = {
      ...base,
      terminalLayoutsByTabId: {
        ...base.terminalLayoutsByTabId,
        t3: {
          ...base.terminalLayoutsByTabId.t3!,
          ptyIdsByLeafId: { [leaf(3)]: targetPtyId }
        }
      }
    }
    let liveTitle = 'Initial title'
    const sessionListeners = new Set<
      (hostId: ExecutionHostId | null, workspaces?: ReadonlySet<string>) => void
    >()
    const store = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getPtyBindingGeneration: () => undefined,
      getPtyBindingGenerationVersion: () => 0,
      getHeldLayouts: () => ({}),
      onWorkspaceSessionWritten: (
        listener: (hostId: ExecutionHostId | null, workspaces?: ReadonlySet<string>) => void
      ) => {
        sessionListeners.add(listener)
        return () => {
          sessionListeners.delete(listener)
        }
      },
      onStateWritten: () => () => {}
    }
    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: (ptyId) => (ptyId === targetPtyId ? liveTitle : null)
    })

    const jsonSpy = vi.spyOn(WorkspaceLayoutLoadReport, 'stableJson')
    const isPublishedLayout = (value: unknown): boolean =>
      typeof value === 'object' &&
      value !== null &&
      'worktreeId' in value &&
      'tabs' in value &&
      'groups' in value
    const projectedJsonBuilds = (): number =>
      jsonSpy.mock.calls.filter(([value]) => isPublishedLayout(value)).length
    try {
      const received: unknown[] = []
      const sub = stream.subscribe((event) => received.push(event))
      expect(sub.snapshot.length).toBeGreaterThan(20)
      expect(jsonSpy).toHaveBeenCalledTimes(0)
      expect(projectedJsonBuilds()).toBe(0)

      // Live-title-only update reuses the same ProjectedLayout reference and builds zero stableJson strings.
      liveTitle = 'Updated title'
      stream.markLiveTitlesDirty(targetPtyId)
      await Promise.resolve()
      expect(received).toHaveLength(1)
      expect(jsonSpy).toHaveBeenCalledTimes(0)
      expect(projectedJsonBuilds()).toBe(0)

      // Editing a single workspace diffs structurally without stableJson in the layout stream.
      const edit = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
        type: 'renameTab',
        workspace: key(3),
        tabId: 't3',
        kind: 'custom',
        title: 'Renamed 3'
      })
      expect(edit.session).not.toBeNull()
      session = edit.session!
      jsonSpy.mockClear()
      for (const listener of sessionListeners) {
        listener(LOCAL_EXECUTION_HOST_ID, new Set(edit.workspaces ?? [key(3)]))
      }
      await Promise.resolve()
      expect(received).toHaveLength(2)
      expect(jsonSpy).toHaveBeenCalledTimes(0)
      expect(projectedJsonBuilds()).toBe(0)
      sub.unsubscribe()
    } finally {
      jsonSpy.mockRestore()
    }
  })
})
