// Main's surfaces kept per workspace across writes must equal surfaces projected afresh, or a pane main moved goes unpublished.

import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import {
  fleet,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { projectRuntimeSurfaces } from '../records/runtime-leaf-record-projection'
import { TerminalSurfaceIndex } from './terminal-surface-index'
import { WorkspaceSurfaceCache } from './terminal-surface-workspaces'
import {
  loadWholePartition,
  reloadWorkspaces,
  type PartitionLoad
} from './workspace-layout-partition-reload'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const WRITES: LayoutCommand[] = [
  { type: 'renameTab', workspace: key(3), tabId: 't3', kind: 'custom', title: 'renamed' },
  { type: 'splitPane', workspace: key(4), tabId: 't4', leafId: leaf(4), direction: 'vertical' },
  { type: 'closeTabs', workspace: key(5), tabIds: ['t5'] },
  { type: 'createTerminalTab', workspace: key(40), tabId: 'n1', leafId: leaf(800) },
  { type: 'createTerminalTab', workspace: key(6), tabId: 'n2', leafId: leaf(801) }
]

function indexOver(read: () => PartitionLoad): TerminalSurfaceIndex {
  const reads: WorkspaceLayoutReads = {
    readPartition: () => read().loaded,
    onLayoutOperationCommitted: () => () => {}
  }
  return new TerminalSurfaceIndex({
    reads: () => reads,
    hostIds: () => [LOCAL_EXECUTION_HOST_ID],
    homeHostId: () => LOCAL_EXECUTION_HOST_ID,
    generatedTitlesEnabled: () => false,
    onChanged: () => {}
  })
}

describe('main surfaces kept per workspace', () => {
  it('match a fresh projection after each write, and keep their object when nothing moved', () => {
    let session = fleet()
    let load = loadWholePartition(LOCAL_EXECUTION_HOST_ID, session, nameBasedLoadContext())
    const kept = indexOver(() => load)
    const first = kept.surfaces()
    expect(kept.surfaces()).toBe(first)

    for (const command of WRITES) {
      const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command)
      session = change.session!
      const reloaded = reloadWorkspaces(
        LOCAL_EXECUTION_HOST_ID,
        load,
        session,
        new Set(change.workspaces ?? []),
        nameBasedLoadContext()
      )
      expect(reloaded).not.toBeNull()
      load = reloaded!.load

      const fresh = indexOver(() => load).surfaces()
      const surfaces = kept.surfaces()
      expect(surfaces.tabs).toEqual(fresh.tabs)
      expect(surfaces.leaves).toEqual(fresh.leaves)
      expect([...surfaces.paneFacts]).toEqual([...fresh.paneFacts])
      expect([...surfaces.worktreeIds]).toEqual([...fresh.worktreeIds])
      // The per-workspace projection lists what the whole-partition projection lists.
      const whole = projectRuntimeSurfaces([load.loaded], false)
      expect(surfaces.tabs).toEqual([...whole.tabs.values()])
    }

    // A rename that changes no surface keeps the published object, so nothing is reinstalled.
    const before = kept.surfaces()
    const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'setTabProps',
      workspace: key(7),
      tabId: 't7',
      color: 'red'
    })
    load = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      load,
      change.session!,
      new Set(change.workspaces ?? []),
      nameBasedLoadContext()
    )!.load
    expect(kept.surfaces()).toBe(before)
  })
})

describe('main surfaces when only the whole projection is exact', () => {
  it('drop the shares kept per workspace, so none outlives its workspace', () => {
    const load = loadWholePartition(LOCAL_EXECUTION_HOST_ID, fleet(), nameBasedLoadContext()).loaded
    const server = toRuntimeExecutionHostId('env-1')
    const hostIds: ExecutionHostId[] = [LOCAL_EXECUTION_HOST_ID, server]
    const routes = new Map<string, ExecutionHostId | null>(
      Object.keys(load.layout.workspaces).map((key) => [key, LOCAL_EXECUTION_HOST_ID])
    )
    const cache = new WorkspaceSurfaceCache()
    const first = cache.shares(hostIds, [load, null], routes, false)!
    expect(cache.shares(hostIds, [load, null], routes, false)![0]).toBe(first[0])

    // Identical redundant copies already held locally do not spill, so cached shares stay exact.
    expect(cache.shares(hostIds, [load, load], routes, false)![0]).toBe(first[0])

    // When the server partition holds a local tab not held locally, only the whole projection is exact.
    expect(cache.shares(hostIds, [null, load], routes, false)).toBeNull()
    expect(cache.shares(hostIds, [load, null], routes, false)![0]).not.toBe(first[0])
  })

  it('falls back to whole projection when two replaced workspaces gain the same new tab id in one batch', () => {
    const base = fleet()
    let load = loadWholePartition(LOCAL_EXECUTION_HOST_ID, base, nameBasedLoadContext())
    const kept = indexOver(() => load)
    kept.surfaces()

    // Inject the same new terminal tab id into two workspaces in one partial reload batch.
    const sharedTabId = 'dup-batch-tab'
    const makeRow = (ws: string) => ({
      id: sharedTabId,
      ptyId: null,
      worktreeId: ws,
      title: sharedTabId,
      defaultTitle: sharedTabId,
      customTitle: null,
      color: null,
      sortOrder: 9,
      createdAt: 100
    })
    const mutated = {
      ...base,
      tabsByWorktree: {
        ...base.tabsByWorktree,
        [key(3)]: [...base.tabsByWorktree[key(3)]!, makeRow(key(3))],
        [key(4)]: [...base.tabsByWorktree[key(4)]!, makeRow(key(4))]
      },
      terminalLayoutsByTabId: {
        ...base.terminalLayoutsByTabId,
        [sharedTabId]: {
          root: { type: 'leaf' as const, leafId: leaf(990) },
          activeLeafId: leaf(990),
          expandedLeafId: null,
          ptyIdsByLeafId: {}
        }
      }
    }
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      load,
      mutated,
      new Set([key(3), key(4)]),
      nameBasedLoadContext()
    )
    expect(reloaded).not.toBeNull()
    load = reloaded!.load

    const surfaces = kept.surfaces()
    const fresh = indexOver(() => load).surfaces()
    expect(surfaces.tabs).toEqual(fresh.tabs)
    expect(surfaces.leaves).toEqual(fresh.leaves)
    expect(surfaces.tabs.filter((tab) => tab.tabId === sharedTabId)).toHaveLength(1)
  })
})
