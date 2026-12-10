// Scale cache oracle: exercises incremental persistence, partial reload, stream frames, surface index,
// and owned session rows above MAX_LAYOUT_CACHE_ORACLE_WORKSPACES (64), where the e2e oracle skips.

import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  getDefaultSettings,
  getDefaultWorkspaceSession
} from '../../../../shared/orca-profiles/constants'
import {
  diffJsonValues,
  diffStringOrder,
  diffStringSets,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  loadWorkspaceLayoutWithoutReport,
  workspaceKeys
} from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  publishWorkspaceLayout,
  type PublishedWorkspaceLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { applyPtyBinding } from '../../../persistence/loading-store/terminal-bindings/pty-binding-session-update'
import { removeWorkspaceSessionOwner } from '../../../persistence/restoring-sessions/session-owner-removal'
import { windowViewPatchForMain } from '../../../persistence/window-save-view'
import { windowViewRecordOf } from '../../../../shared/workspace-layout/persistence/window-view-record'
import { loadLayoutCommand } from '../../../persistence/terminal-topology/pane-admission/layout-command-slice'
import {
  addEditor,
  addTerminal,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { runWithSlicedOracle } from '../../../persistence/terminal-topology/pane-admission/sliced-command-load-oracle'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { mobileSnapshotUnchanged } from '../../session-tabs/publication/mobile-session-snapshot-equality'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { createMainRowExternalChangeReader, MainOwnedSessionRows } from './main-owned-session-rows'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'
import {
  WorkspaceViewReports,
  type WorkspaceViewReport
} from '../../view-facts/workspace-view-reports'
import { mainLeavesBindingPty } from './pty-pane-query'
import { composeMainTerminalSurfaces } from './main-terminal-surface-compose'
import { mainTerminalSurfaces } from './main-terminal-surfaces'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { WorkspaceLayoutStream, type WorkspaceLayoutReads } from './workspace-layout-stream'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const WORKSPACE_COUNT = 220

function seedLargeSession(count: number): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: {},
    lastVisitedAtByWorktreeId: {},
    defaultTerminalTabsAppliedByWorktreeId: {},
    terminalTopologyRevisionByRepoId: { r: 1 },
    markdownFrontmatterVisible: { '/fleet/w0/README.md': true }
  }
  for (let i = 0; i < count; i++) {
    const ws = key(i)
    const tabId = `tab-${i}-a`
    const firstLeaf = leaf(i * 4 + 1)
    const secondLeaf = i % 5 === 0 ? leaf(i * 4 + 2) : undefined
    addTerminal(session, ws, tabId, secondLeaf ? [firstLeaf, secondLeaf] : [firstLeaf], {
      groupId: `grp-${i}-1`
    })
    session.activeTabIdByWorktree![ws] = tabId
    session.activeGroupIdByWorktree![ws] = `grp-${i}-1`
    session.activeFileIdByWorktree![ws] = null
    session.activeBrowserTabIdByWorktree![ws] = null
    session.activeTabTypeByWorktree![ws] = 'terminal'
    session.lastVisitedAtByWorktreeId![ws] = 1_700_000_000_000 + i
    session.defaultTerminalTabsAppliedByWorktreeId![ws] = true
    if (i % 7 === 0) {
      addEditor(session, ws, `ed-${i}`, `/fleet/w${i}/index.ts`)
    }
    if (i % 10 === 0) {
      const secondTabId = `tab-${i}-b`
      const thirdLeaf = leaf(i * 4 + 3)
      session.tabsByWorktree[ws]!.push({
        id: secondTabId,
        ptyId: null,
        worktreeId: ws,
        title: secondTabId,
        defaultTitle: secondTabId,
        customTitle: null,
        color: null,
        sortOrder: 2,
        createdAt: 1_700_000_000_000
      })
      session.terminalLayoutsByTabId[secondTabId] = {
        root: { type: 'leaf', leafId: thirdLeaf },
        activeLeafId: thirdLeaf,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      }
      session.unifiedTabs![ws]!.push({
        id: secondTabId,
        entityId: secondTabId,
        contentType: 'terminal',
        label: secondTabId,
        groupId: `grp-${i}-1`,
        worktreeId: ws,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        sortOrder: 2,
        createdAt: 1_700_000_000_000,
        customLabel: null,
        color: null
      })
      session.tabGroups![ws]![0]!.tabOrder.push(secondTabId)
    }
  }
  return session
}

function makeRowsHost(
  held: Map<string, RuntimeMobileSessionTabsSnapshot>,
  reads: () => WorkspaceLayoutReads,
  views: ReadonlyMap<string, WorkspaceViewReport>,
  instanceIds: ReadonlyMap<string, string>
): MainTerminalSurfacesHost {
  return {
    store: () => null,
    reads,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    registered: () => null,
    exited: () => false,
    paneStartFact: () => null,
    readyGraphPublisher: () => null,
    publish: () => {},
    heldRows: () => held,
    replaceHeldRows: (worktreeId, next) => {
      held.set(worktreeId, next)
    },
    fenceRows: (rows) => rows,
    viewOf: (worktreeId) => views.get(worktreeId) ?? null,
    publicationEpoch: (prev) => prev ?? 'epoch-1',
    worktreeInstanceId: (worktreeId) => instanceIds.get(worktreeId),
    keepsRuntimePage: () => false,
    runtimePageIds: () => new Set(),
    livePage: () => ({ certificateFailure: null })
  }
}

function summarizePaneFacts(
  paneFacts: ReturnType<TerminalSurfaceIndex['surfaces']>['paneFacts']
): Record<string, unknown> {
  return Object.fromEntries(paneFacts)
}

describe('layout cache oracle at scale (> MAX_LAYOUT_CACHE_ORACLE_WORKSPACES)', () => {
  it('matches full recompute across 220 workspaces for split, close, move, rename, bind/unbind, and workspace remove', async () => {
    let session = seedLargeSession(WORKSPACE_COUNT)
    expect(workspaceKeys(session).length).toBe(WORKSPACE_COUNT)
    expect(WORKSPACE_COUNT).toBeGreaterThan(MAX_LAYOUT_CACHE_ORACLE_WORKSPACES)

    const writeListeners = new Set<
      (hostId: ExecutionHostId, workspaces?: ReadonlySet<string>) => void
    >()
    const stateListeners = new Set<(domains?: readonly string[]) => void>()
    const store = {
      getWorkspaceSession: (_hostId?: ExecutionHostId | null) => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      onWorkspaceSessionWritten: (
        listener: (hostId: ExecutionHostId, workspaces?: ReadonlySet<string>) => void
      ) => {
        writeListeners.add(listener)
        return () => {
          writeListeners.delete(listener)
        }
      },
      onStateWritten: (listener: (domains?: readonly string[]) => void) => {
        stateListeners.add(listener)
        return () => {
          stateListeners.delete(listener)
        }
      }
    }

    let listingToken: object = {}
    const rehomedOffLocal = new Set<string>()
    const homeHostId = (wsKey: string): ExecutionHostId | null =>
      rehomedOffLocal.has(wsKey) ? null : LOCAL_EXECUTION_HOST_ID

    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId,
      routeListingToken: () => listingToken,
      liveTitle: () => null,
      paneStartFact: () => null
    })

    const clientCache = new Map<string, PublishedWorkspaceLayout>()
    let lastSeq = 0
    const {
      snapshot,
      seq: initialSeq,
      unsubscribe
    } = stream.subscribe((event: WorkspaceLayoutStreamEvent) => {
      expect(event.seq).toBe(lastSeq + 1)
      lastSeq = event.seq ?? lastSeq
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
    lastSeq = initialSeq
    for (const entry of snapshot) {
      clientCache.set(entry.key, entry.layout)
    }

    const index = new TerminalSurfaceIndex({
      reads: () => stream,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      homeHostId,
      savedSession: (hostId) => (hostId === LOCAL_EXECUTION_HOST_ID ? session : null),
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })
    index.start()

    const heldRows = new Map<string, RuntimeMobileSessionTabsSnapshot>()
    const views = new Map<string, WorkspaceViewReport>()
    const instanceIds = new Map<string, string>()
    const rowsHost = makeRowsHost(heldRows, () => stream, views, instanceIds)
    const ownedRows = new MainOwnedSessionRows(index, rowsHost)
    ownedRows.refresh()

    const commitAndVerifyAllCaches = async (
      label: string,
      nextSession: WorkspaceSessionState,
      written: ReadonlySet<string> | undefined
    ): Promise<void> => {
      session = nextSession
      for (const listener of writeListeners) {
        listener(LOCAL_EXECUTION_HOST_ID, written)
      }
      // Flush stream microtask so records frames are delivered and partition reloads run.
      const reply = await stream.replyAfterCommit(async () => ({}))
      expect(reply.frameSeq).toBe(lastSeq)
      ownedRows.refresh(undefined, true)

      const fullLoaded = loadWorkspaceLayoutWithoutReport(
        LOCAL_EXECUTION_HOST_ID,
        session,
        nameBasedLoadContext()
      )

      // 1. Partial partition reload vs full load
      const actualPartition = stream.readPartition(LOCAL_EXECUTION_HOST_ID)
      expect(actualPartition, `${label}: partition present`).not.toBeNull()
      expect(
        diffStringOrder(
          `${label}.partition.order`,
          Object.keys(actualPartition!.layout.workspaces),
          Object.keys(fullLoaded.layout.workspaces)
        )
      ).toBeNull()
      expect(
        diffJsonValues(
          `${label}.partition.workspaces`,
          actualPartition!.layout.workspaces,
          fullLoaded.layout.workspaces
        )
      ).toEqual([])
      expect(
        diffJsonValues(
          `${label}.partition.desktopView`,
          actualPartition!.desktopView,
          fullLoaded.desktopView
        )
      ).toEqual([])

      // 2. Incremental stream records frames vs fresh publishWorkspaceLayout
      const expectedPublished = new Map<string, PublishedWorkspaceLayout>()
      for (const [wsKey, ws] of Object.entries(fullLoaded.layout.workspaces)) {
        if (homeHostId(wsKey) === LOCAL_EXECUTION_HOST_ID) {
          expectedPublished.set(wsKey, publishWorkspaceLayout(ws, LOCAL_EXECUTION_HOST_ID))
        }
      }
      expect(
        diffStringSets(`${label}.stream.keys`, clientCache.keys(), expectedPublished.keys())
      ).toBeNull()
      for (const [wsKey, expectedLayout] of expectedPublished) {
        const diffs = diffJsonValues(
          `${label}.stream[${wsKey}]`,
          clientCache.get(wsKey),
          expectedLayout
        )
        expect(diffs).toEqual([])
      }

      // 3. Incremental TerminalSurfaceIndex + WorkspaceSurfaceCache vs fresh index
      const actualSurfaces = index.surfaces()
      const freshIndex = new TerminalSurfaceIndex({
        reads: () => ({
          readPartition: () => fullLoaded,
          onLayoutOperationCommitted: () => () => {}
        }),
        hostIds: () => [LOCAL_EXECUTION_HOST_ID],
        homeHostId,
        savedSession: () => session,
        generatedTitlesEnabled: () => false,
        onChanged: () => {}
      })
      const expectedSurfaces = freshIndex.surfaces()
      expect(
        diffStringSets(
          `${label}.surfaces.worktreeIds`,
          actualSurfaces.worktreeIds,
          expectedSurfaces.worktreeIds
        )
      ).toBeNull()
      expect(
        diffJsonValues(`${label}.surfaces.tabs`, actualSurfaces.tabs, expectedSurfaces.tabs)
      ).toEqual([])
      expect(
        diffJsonValues(`${label}.surfaces.leaves`, actualSurfaces.leaves, expectedSurfaces.leaves)
      ).toEqual([])
      expect(
        diffJsonValues(
          `${label}.surfaces.paneFacts`,
          summarizePaneFacts(actualSurfaces.paneFacts),
          summarizePaneFacts(expectedSurfaces.paneFacts)
        )
      ).toEqual([])
      // The by-terminal pane index of the (possibly reused) surfaces vs a scan of their leaves.
      for (const ptyId of new Set(expectedSurfaces.leaves.flatMap((l) => l.ptyId ?? []))) {
        expect(
          diffJsonValues(
            `${label}.leavesBindingPty[${ptyId}]`,
            mainLeavesBindingPty(actualSurfaces, ptyId),
            expectedSurfaces.leaves.filter((l) => l.ptyId === ptyId)
          )
        ).toEqual([])
      }

      // 4. Incremental MainOwnedSessionRows (changedOnly=true) vs fresh full refresh
      const freshReads: WorkspaceLayoutReads = {
        readPartition: () => fullLoaded,
        onLayoutOperationCommitted: () => () => {}
      }
      const freshHeld = new Map<string, RuntimeMobileSessionTabsSnapshot>()
      const freshRows = new MainOwnedSessionRows(
        freshIndex,
        makeRowsHost(freshHeld, () => freshReads, views, instanceIds)
      )
      freshRows.refresh()
      for (const wsKey of new Set([...heldRows.keys(), ...freshHeld.keys()])) {
        const actual = heldRows.get(wsKey)
        const expected = freshHeld.get(wsKey)
        if (!expected) {
          // Removed workspace must hold zero tabs (empty snapshot) rather than stale rows.
          expect(actual?.tabs ?? [], `${label}.rows[${wsKey}] removed`).toEqual([])
          continue
        }
        expect(actual, `${label}.rows[${wsKey}] present`).toBeDefined()
        expect(
          mobileSnapshotUnchanged(actual!, expected),
          `${label}.rows[${wsKey}] matches full refresh`
        ).toBe(true)
      }
    }

    let slicedCommandsChecked = 0
    const runCommand = async (label: string, command: LayoutCommand): Promise<void> => {
      // Compare sliced command persistence directly against full-partition load+apply+patch
      // using the same RecordedCommandClock (bypassing MAX_LAYOUT_CACHE_ORACLE_WORKSPACES).
      const before = session
      if (
        loadLayoutCommand(LOCAL_EXECUTION_HOST_ID, before, command, nameBasedLoadContext()).sliced
      ) {
        slicedCommandsChecked += 1
      }
      const slicedResult = runWithSlicedOracle('scale-sliced-command', label, () =>
        applyCommandToSession(LOCAL_EXECUTION_HOST_ID, before, command)
      )
      expect(slicedResult.value.ok, `${label}: command succeeded`).toBe(true)
      expect(slicedResult.session, `${label}: session updated`).not.toBeNull()
      await commitAndVerifyAllCaches(label, slicedResult.session!, slicedResult.workspaces)
    }

    // 1. Create a new terminal tab in workspace 12
    const newTabId = 'tab-12-new'
    const newTabLeaf = leaf(9001)
    await runCommand('create-terminal-tab', {
      type: 'createTerminalTab',
      workspace: key(12),
      tabId: newTabId,
      leafId: newTabLeaf,
      createdAt: 1_700_000_000_100
    })

    // 2. Split a pane in workspace 12
    const splitLeaf = leaf(9002)
    await runCommand('split-pane', {
      type: 'splitPane',
      workspace: key(12),
      tabId: newTabId,
      leafId: newTabLeaf,
      newLeafId: splitLeaf,
      direction: 'vertical'
    })

    // 3. Terminal bind on both panes in workspace 12 (and another in workspace 150)
    const bound1 = applyPtyBinding(
      {
        worktreeId: key(12),
        tabId: newTabId,
        leafId: newTabLeaf,
        ptyId: 'pty-scale-1',
        incarnationId: 'inc-scale-1'
      },
      session,
      key(12),
      `${newTabId}:${newTabLeaf}`
    )
    await commitAndVerifyAllCaches('bind-pane-1', bound1.session, bound1.workspaces)

    const bound2 = applyPtyBinding(
      {
        worktreeId: key(12),
        tabId: newTabId,
        leafId: splitLeaf,
        ptyId: 'pty-scale-2',
        incarnationId: 'inc-scale-2'
      },
      session,
      key(12),
      `${newTabId}:${splitLeaf}`
    )
    await commitAndVerifyAllCaches('bind-pane-2', bound2.session, bound2.workspaces)

    const bound150 = applyPtyBinding(
      {
        worktreeId: key(150),
        tabId: 'tab-150-a',
        leafId: leaf(150 * 4 + 1),
        ptyId: 'pty-scale-150',
        incarnationId: 'inc-scale-150'
      },
      session,
      key(150),
      `tab-150-a:${leaf(150 * 4 + 1)}`
    )
    await commitAndVerifyAllCaches('bind-pane-150', bound150.session, bound150.workspaces)

    // 3b. External host inputs (view report, held snapshot rewrite, instanceId) change on untouched
    // workspaces before an incremental layout write on another workspace.
    views.set(key(30), {
      view: {
        activeGroupId: 'grp-30-1',
        activeTabByGroup: { 'grp-30-1': 'tab-30-b' }
      },
      fromWindow: true
    })
    const prevHeld40 = heldRows.get(key(40))!
    heldRows.set(key(40), {
      ...prevHeld40,
      tabs: prevHeld40.tabs.map((tab) => ({ ...tab, title: 'External Stale Title' }))
    })
    instanceIds.set(key(50), 'inst-50-v2')

    // 4. Rename tab and rename pane
    await runCommand('rename-tab', {
      type: 'renameTab',
      workspace: key(12),
      tabId: newTabId,
      kind: 'custom',
      title: 'Scale Renamed'
    })
    await runCommand('rename-pane', {
      type: 'renamePane',
      workspace: key(12),
      tabId: newTabId,
      leafId: splitLeaf,
      title: 'Right Split'
    })

    // 4b. Window view patch (active pane focus + view selection) interleaved with commands
    const viewRecord = windowViewRecordOf(
      LOCAL_EXECUTION_HOST_ID,
      session,
      [key(12)],
      new Set(['terminalLayoutsByTabId'])
    )
    viewRecord.panes = {
      ...viewRecord.panes,
      [newTabId]: { activeLeafId: splitLeaf, expandedLeafId: null }
    }
    const viewPatch = windowViewPatchForMain(
      session,
      {
        activeTabIdByWorktree: { ...session.activeTabIdByWorktree, [key(12)]: newTabId },
        lastVisitedAtByWorktreeId: {
          ...session.lastVisitedAtByWorktreeId,
          [key(12)]: 1_700_000_999_999
        }
      },
      LOCAL_EXECUTION_HOST_ID,
      viewRecord
    )
    expect(viewPatch.unkept).toBeUndefined()
    await commitAndVerifyAllCaches(
      'window-view-patch',
      { ...session, ...viewPatch.patch },
      new Set([key(12)])
    )

    // 4c. Catalog invalidation forces route recheck on next write without losing cached accuracy
    for (const listener of stateListeners) {
      listener(['repos'])
    }

    // 4d. Listing-driven re-home and terminal-registration route invalidation drop untouched re-homed workspaces
    rehomedOffLocal.add(key(60))
    listingToken = {}
    index.invalidateRouting()
    await runCommand('rename-after-listing-rehome', {
      type: 'renameTab',
      workspace: key(12),
      tabId: newTabId,
      kind: 'custom',
      title: 'After Listing Rehome'
    })
    expect(clientCache.has(key(60))).toBe(false)

    rehomedOffLocal.add(key(61))
    stream.invalidateRoutes()
    index.invalidateRouting()
    await runCommand('rename-after-terminal-rehome', {
      type: 'renameTab',
      workspace: key(12),
      tabId: newTabId,
      kind: 'custom',
      title: 'After Terminal Rehome'
    })
    expect(clientCache.has(key(61))).toBe(false)

    // 5. Move tab (split into a new group, then move tab back across groups) and move pane
    await runCommand('split-group', {
      type: 'splitGroup',
      workspace: key(10),
      tabId: 'tab-10-b',
      besideGroupId: 'grp-10-1',
      direction: 'right'
    })
    const groupAfterSplit = clientCache
      .get(key(10))
      ?.groups.find((group) => group.tabIds.includes('tab-10-b'))?.id
    expect(groupAfterSplit).toBeDefined()
    expect(groupAfterSplit).not.toBe('grp-10-1')
    await runCommand('move-tab', {
      type: 'moveTab',
      workspace: key(10),
      tabId: 'tab-10-b',
      toGroupId: 'grp-10-1',
      index: 0,
      isPinned: true
    })
    const groupAfterMove = clientCache
      .get(key(10))
      ?.groups.find((group) => group.tabIds.includes('tab-10-b'))?.id
    expect(groupAfterMove).toBe('grp-10-1')
    await runCommand('move-pane', {
      type: 'movePane',
      workspace: key(12),
      tabId: newTabId,
      leafId: splitLeaf,
      targetLeafId: newTabLeaf,
      side: 'left'
    })
    await runCommand('move-pane-to-new-tab', {
      type: 'movePaneToNewTab',
      workspace: key(20),
      tabId: 'tab-20-a',
      leafId: leaf(20 * 4 + 2),
      groupId: 'grp-20-1',
      index: 1
    })

    // 6. Terminal unbind (releasePaneTerminal)
    await runCommand('unbind-pane', {
      type: 'releasePaneTerminal',
      workspace: key(12),
      tabId: newTabId,
      leafId: splitLeaf,
      ptyId: 'pty-scale-2'
    })

    // 7. Close split pane, then close a tab
    await runCommand('close-pane', {
      type: 'closePane',
      workspace: key(12),
      tabId: newTabId,
      leafId: splitLeaf
    })
    await runCommand('close-tab', {
      type: 'closeTabs',
      workspace: key(150),
      tabIds: ['tab-150-a'],
      recordClose: 'user'
    })

    // 8. Workspace remove (remove workspace 180 and workspace 200)
    const afterRemove180 = removeWorkspaceSessionOwner(session, key(180))!
    await commitAndVerifyAllCaches('remove-workspace-180', afterRemove180, new Set([key(180)]))

    const afterRemove200 = removeWorkspaceSessionOwner(session, key(200))!
    await commitAndVerifyAllCaches('remove-workspace-200', afterRemove200, new Set([key(200)]))

    // Verify workspace count dropped as expected, sliced persistence actually ran, and no stale entries leaked.
    expect(slicedCommandsChecked).toBeGreaterThanOrEqual(8)
    expect(clientCache.has(key(180))).toBe(false)
    expect(clientCache.has(key(200))).toBe(false)
    expect(heldRows.get(key(180))?.tabs ?? []).toEqual([])
    expect(heldRows.get(key(200))?.tabs ?? []).toEqual([])

    index.stop()
    unsubscribe()
  })

  it('scopes routing invalidation and owned-row refreshes to changed workspaces using the real external change reader', async () => {
    let session = seedLargeSession(WORKSPACE_COUNT)
    const writeListeners = new Set<
      (hostId: ExecutionHostId, workspaces?: ReadonlySet<string>) => void
    >()
    const opListeners = new Set<(hostIds: readonly ExecutionHostId[] | null) => void>()
    const stateListeners = new Set<(domains?: readonly string[]) => void>()
    const store = {
      getWorkspaceSession: (_hostId?: ExecutionHostId | null) => session,
      getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
      getSettings: () => ({ ...getDefaultSettings('/tmp'), tabAutoGenerateTitle: false }),
      onWorkspaceSessionWritten: (
        listener: (hostId: ExecutionHostId, workspaces?: ReadonlySet<string>) => void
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
      onStateWritten: (listener: (domains?: readonly string[]) => void) => {
        stateListeners.add(listener)
        return () => stateListeners.delete(listener)
      }
    }

    let homeCalls = 0
    const rehomedOffLocal = new Set<string>()
    const homeHostId = (wsKey: string): ExecutionHostId | null => {
      homeCalls++
      return rehomedOffLocal.has(wsKey) ? null : LOCAL_EXECUTION_HOST_ID
    }
    const stream = new WorkspaceLayoutStream({
      store: () => store,
      homeHostId,
      routeListingToken: () => 1,
      liveTitle: () => null,
      paneStartFact: () => null
    })
    const sub = stream.subscribe(() => {})

    const ptys = new Map<string, { worktreeId: string; incarnationId: string | null }>()
    const heldRows = new MobileSessionSnapshotsByWorktree()
    const viewReports = new WorkspaceViewReports()
    const instanceIds = new Map<string, string>()
    let hasWindow = true
    const rendererGen: string | null = 'gen-1'
    const externalRowChanges = createMainRowExternalChangeReader({
      store: () => store,
      viewReports,
      heldRows,
      hasHostWindow: () => hasWindow,
      rendererGeneration: () => rendererGen
    })
    let viewOfCalls = 0
    const fakeRuntime = {}
    const publisher = mainTerminalSurfaces(fakeRuntime, () => ({
      store: () => store,
      reads: () => stream,
      homeHostId,
      registered: (id) => ptys.get(id) ?? null,
      exited: () => false,
      paneStartFact: () => null,
      readyGraphPublisher: () => 1,
      publish: (_win, graph) => {
        publisher.withMainSurfaces(1, graph)
      },
      heldRows: () => heldRows,
      replaceHeldRows: (worktreeId, next) => {
        heldRows.set(worktreeId, next)
      },
      fenceRows: (rows) => rows,
      viewOf: (worktreeId) => {
        viewOfCalls++
        return viewReports.viewOf(worktreeId, hasWindow)
      },
      publicationEpoch: (prev) => prev ?? 'epoch-1',
      worktreeInstanceId: (worktreeId) => instanceIds.get(worktreeId),
      keepsRuntimePage: () => false,
      runtimePageIds: () => new Set(),
      livePage: () => ({ certificateFailure: null }),
      externalRowChanges
    }))

    const baseGraph = {
      tabs: [],
      leaves: [],
      mountedLeaves: [
        {
          tabId: 'tab-12-a',
          leafId: leaf(12 * 4 + 1),
          paneRuntimeId: 1,
          paneTitle: 'shell',
          paneTitleAuthoritativeRevision: 1
        }
      ]
    }
    publisher.withMainSurfaces(1, baseGraph)
    viewReports.recordWindow(1, rendererGen, {})
    publisher.refreshOwnedRows()

    // Commit split + PTY bind + register PTY on workspace 12.
    const splitLeaf = leaf(9501)
    const splitRes = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'splitPane',
      workspace: key(12),
      tabId: 'tab-12-a',
      leafId: leaf(12 * 4 + 1),
      newLeafId: splitLeaf,
      direction: 'vertical'
    })
    session = splitRes.session!
    for (const l of writeListeners) {
      l(LOCAL_EXECUTION_HOST_ID, splitRes.workspaces)
    }
    for (const l of opListeners) {
      l([LOCAL_EXECUTION_HOST_ID])
    }

    const bound = applyPtyBinding(
      {
        worktreeId: key(12),
        tabId: 'tab-12-a',
        leafId: splitLeaf,
        ptyId: 'pty-scoped-12',
        incarnationId: 'inc-scoped-12'
      },
      session,
      key(12),
      `tab-12-a:${splitLeaf}`
    )
    session = bound.session
    for (const l of writeListeners) {
      l(LOCAL_EXECUTION_HOST_ID, bound.workspaces)
    }
    for (const l of opListeners) {
      l([LOCAL_EXECUTION_HOST_ID])
    }

    // Scoped terminalRegistered must NOT re-route all 220 workspaces.
    homeCalls = 0
    ptys.set('pty-scoped-12', { worktreeId: key(12), incarnationId: 'inc-scoped-12' })
    publisher.terminalRegistered('pty-scoped-12', key(12))
    expect(homeCalls).toBeLessThan(10)
    expect(publisher.findPaneForPty('pty-scoped-12')).toEqual({
      worktreeId: key(12),
      tabId: 'tab-12-a',
      leafId: splitLeaf
    })

    const refreshScoped = (): void => {
      viewOfCalls = 0
      publisher.refreshOwnedRows(undefined, true)
      expect(viewOfCalls).toBeLessThan(10)
    }

    // Scoped refreshOwnedRows(undefined, true) with unchanged external inputs inspects only workspace 12
    // and never forces full-partition materialization on the deferred ProjectedPartition.
    refreshScoped()
    expect(stream.readPartitionView(LOCAL_EXECUTION_HOST_ID)?.cachedLoaded()).toBeNull()

    // Real WorkspaceViewReports update for workspace 30 refreshes only workspace 30 without scanning all 220.
    viewReports.recordWindow(1, rendererGen, {
      [key(30)]: { activeGroupId: 'grp-30-1', activeTabByGroup: { 'grp-30-1': 'tab-30-b' } }
    })
    refreshScoped()
    expect(heldRows.get(key(30))?.activeTabId).toBe(`tab-30-b::${leaf(30 * 4 + 3)}`)

    // Real paired-client view report + drop on workspace 60 refresh only workspace 60 and update its active tab.
    viewReports.reportFromClient(
      'paired-client-1',
      { [key(60)]: 'grp-60-1' },
      { [key(60)]: { activeGroupId: 'grp-60-1', activeTabByGroup: { 'grp-60-1': 'tab-60-b' } } }
    )
    refreshScoped()
    expect(heldRows.get(key(60))?.activeTabId).toBe(`tab-60-b::${leaf(60 * 4 + 3)}`)
    viewReports.dropClient('paired-client-1')
    refreshScoped()
    expect(heldRows.get(key(60))?.activeTabId).not.toBe(`tab-60-b::${leaf(60 * 4 + 3)}`)

    // Real held-row write (ws 40) and delete (ws 41) refresh only those workspaces and restore main's authoritative rows.
    const held40 = heldRows.get(key(40))!
    heldRows.set(key(40), {
      ...held40,
      tabs: [],
      activeTabId: null,
      snapshotVersion: held40.snapshotVersion + 1
    })
    refreshScoped()
    expect(heldRows.get(key(40))?.tabs.length).toBe(held40.tabs.length)
    expect(heldRows.get(key(40))?.activeTabId).toBe(held40.activeTabId)
    const held41 = heldRows.get(key(41))!
    heldRows.delete(key(41))
    refreshScoped()
    expect(heldRows.get(key(41))?.tabs.length).toBe(held41.tabs.length)
    expect(heldRows.get(key(41))?.activeTabId).toBe(held41.activeTabId)

    // Real worktreeMeta store write triggers a global refresh so workspace 50 gets its new instanceId.
    instanceIds.set(key(50), 'inst-50-v2')
    for (const l of stateListeners) {
      l(['worktreeMeta'])
    }
    publisher.refreshOwnedRows(undefined, true)
    expect(heldRows.get(key(50))?.worktreeInstanceId).toBe('inst-50-v2')

    // Host window detachment drops window view precedence on workspace 30.
    hasWindow = false
    publisher.refreshOwnedRows(undefined, true)
    expect(heldRows.get(key(30))?.activeTabId).not.toBe(`tab-30-b::${leaf(30 * 4 + 3)}`)

    // Scoped terminalRegistered when a workspace DOES re-home off local must drop ownership immediately.
    rehomedOffLocal.add(key(12))
    publisher.terminalRegistered('pty-scoped-12', key(12))
    expect(publisher.ownsWorkspace(key(12))).toBe(false)

    // Verify composeMainTerminalSurfaces parity on mounted + bound leaves.
    const composed = composeMainTerminalSurfaces(
      baseGraph,
      publisher.surfaces(),
      (id) => ptys.get(id) ?? null,
      () => false
    )
    expect(composed.tabs.length).toBe(publisher.surfaces().tabs.length)
    expect(composed.leaves.length).toBe(publisher.surfaces().leaves.length)

    sub.unsubscribe()
  })
})
