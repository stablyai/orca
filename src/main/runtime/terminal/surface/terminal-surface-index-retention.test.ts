// Regression guard (PR #63447 scale audit, terminal #1): projectedWorkspaces entries must store
// only { key, workspace, partitionIndex } and resolve current desktopView/facts at read time from
// projectedFrom so old shallow-copied partition maps are never retained across incremental updates.

import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  addTerminal,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { projectedWorkspacesByWorktree } from './projected-workspaces-by-worktree'
import {
  applyIncrementalSurfaceUpdate,
  type IncrementalSurfaceState
} from './terminal-surface-incremental'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { assembleWorkspaceSurfaces, WorkspaceSurfaceCache } from './terminal-surface-workspaces'
import { loadWholePartition, reloadWorkspaces } from './workspace-layout-partition-reload'

const PREV_ORACLE = process.env.ORCA_LAYOUT_CACHE_ORACLE

afterEach(() => {
  if (PREV_ORACLE === undefined) {
    delete process.env.ORCA_LAYOUT_CACHE_ORACLE
  } else {
    process.env.ORCA_LAYOUT_CACHE_ORACLE = PREV_ORACLE
  }
})

function seedSession(): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeTabTypeByWorktree: {}
  }
  for (let i = 0; i < 3; i++) {
    const ws = key(i)
    addTerminal(session, ws, `t-${i}`, [leaf(i * 2 + 1)], { groupId: `g-${i}` })
    session.activeTabIdByWorktree![ws] = `t-${i}`
    session.activeGroupIdByWorktree![ws] = `g-${i}`
    session.activeTabTypeByWorktree![ws] = 'terminal'
  }
  return session
}

function reloadAfterTitleUpdate(
  prevLoad: ReturnType<typeof loadWholePartition>,
  prevSession: WorkspaceSessionState,
  wsIndex: number,
  title: string
) {
  const ws = key(wsIndex)
  const nextSession: WorkspaceSessionState = {
    ...prevSession,
    tabsByWorktree: {
      ...prevSession.tabsByWorktree,
      [ws]: prevSession.tabsByWorktree[ws]!.map((tab) => ({ ...tab, title }))
    },
    unifiedTabs: {
      ...prevSession.unifiedTabs,
      [ws]: prevSession.unifiedTabs![ws]!.map((tab) => ({ ...tab, label: title }))
    }
  }
  const reloaded = reloadWorkspaces(
    LOCAL_EXECUTION_HOST_ID,
    prevLoad,
    nextSession,
    new Set([ws]),
    nameBasedLoadContext()
  )
  expect(reloaded).not.toBeNull()
  // Materialize each reloaded partition before the next write, as WorkspaceLayoutStream.readPartition does.
  const loaded = reloaded!.load.loaded
  return { session: nextSession, load: reloaded!.load, loaded }
}

describe('TerminalSurfaceIndex partition map retention (terminal #1)', () => {
  it('stores only key, workspace, and partitionIndex and resolves current desktopView/facts at read time', () => {
    const s0 = seedSession()
    const l0 = loadWholePartition(LOCAL_EXECUTION_HOST_ID, s0, nameBasedLoadContext())
    const v0 = l0.loaded
    const step1 = reloadAfterTitleUpdate(l0, s0, 0, 'title-1')
    const v1 = step1.loaded
    const step2 = reloadAfterTitleUpdate(step1.load, step1.session, 1, 'title-2')
    const v2 = step2.loaded

    // Sanity check: partial reloads shallow-copy partition maps to fresh identities.
    expect(v1.desktopView).not.toBe(v0.desktopView)
    expect(v2.desktopView).not.toBe(v1.desktopView)
    expect(v1.facts).not.toBe(v0.facts)
    expect(v2.facts).not.toBe(v1.facts)
    expect(v1.facts.terminalRows).not.toBe(v0.facts.terminalRows)
    expect(v2.facts.terminalRows).not.toBe(v1.facts.terminalRows)

    const hostIds: readonly WorkspaceSessionPartitionId[] = [LOCAL_EXECUTION_HOST_ID]
    const routes = new Map<string, WorkspaceSessionPartitionId | null>(
      Object.keys(v0.layout.workspaces).map((k) => [k, LOCAL_EXECUTION_HOST_ID])
    )
    const projectedWorkspaces = projectedWorkspacesByWorktree([v0], hostIds, routes)
    const workspaceSurfaces = new WorkspaceSurfaceCache()
    const incremental: IncrementalSurfaceState = workspaceSurfaces.sharesWithIndex(
      hostIds,
      [v0],
      routes,
      false
    )!
    let current = assembleWorkspaceSurfaces(incremental.assembledFrom)

    const runStep = (prev: typeof v0, next: typeof v0) => {
      const updated = applyIncrementalSurfaceUpdate({
        hostIds,
        loaded: [next],
        titles: false,
        projectedFrom: [prev],
        projectedHostIds: hostIds,
        routes,
        projectedWorkspaces,
        workspaceSurfaces,
        state: incremental,
        current,
        homeOf: () => LOCAL_EXECUTION_HOST_ID
      })
      expect(updated).not.toBeNull()
      current = updated!.current
      incremental.assembledFrom = updated!.assembledFrom
      incremental.shareIndexByKey = updated!.shareIndexByKey
      incremental.spillIndexByKey = updated!.spillIndexByKey
    }

    runStep(v0, v1)
    runStep(v1, v2)

    // Entries must hold no desktopView or facts map references from any version (v0, v1, or v2).
    const forbidden = new Set<unknown>([
      v0.desktopView,
      v0.facts,
      v1.desktopView,
      v1.facts,
      v2.desktopView,
      v2.facts
    ])
    expect(projectedWorkspaces.size).toBe(3)
    for (const entry of projectedWorkspaces.values()) {
      expect(Object.keys(entry).sort()).toEqual(['key', 'partitionIndex', 'workspace'])
      for (const value of Object.values(entry)) {
        expect(forbidden.has(value)).toBe(false)
      }
    }

    // End-to-end TerminalSurfaceIndex resolves current v2 desktopView/facts at read time under the full-recompute oracle.
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    let partition = v0
    const index = new TerminalSurfaceIndex({
      reads: () => ({
        readPartition: () => partition,
        onLayoutOperationCommitted: () => () => {}
      }),
      hostIds: () => hostIds,
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })

    index.surfaces()
    partition = v1
    index.surfaces()
    partition = v2
    index.surfaces()

    for (let i = 0; i < 3; i++) {
      const resolved = index.lastOwnedProjectionOf(key(i))
      expect(resolved?.desktopView).toBe(v2.desktopView)
      expect(resolved?.facts).toBe(v2.facts)
    }
  })
})
