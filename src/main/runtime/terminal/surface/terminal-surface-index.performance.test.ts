// Perf contract (layout-owner census, Performance row): every layout write re-projected main's
// terminal surfaces, 3.5 ms p50 per write at 1,900 workspaces. A read with no write, and routing
// that moved nothing, must not project at all; a write projects once, and reads routing at most
// once per workspace. The bounds hold for an incremental index too.

import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type * as RecordProjection from '../records/runtime-leaf-record-projection'
import type * as ProjectedWorkspaces from './projected-workspaces-by-worktree'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import { TerminalSurfaceIndex } from './terminal-surface-index'

const work = vi.hoisted(() => ({ surfaceProjections: 0, workspaceProjections: 0, routingReads: 0 }))

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock('../records/runtime-leaf-record-projection', async (importOriginal) => {
  const actual = await importOriginal<typeof RecordProjection>()
  return {
    ...actual,
    projectRuntimeSurfaces: (...args: Parameters<typeof actual.projectRuntimeSurfaces>) => {
      work.surfaceProjections++
      return actual.projectRuntimeSurfaces(...args)
    }
  }
})

vi.mock('./projected-workspaces-by-worktree', async (importOriginal) => {
  const actual = await importOriginal<typeof ProjectedWorkspaces>()
  return {
    ...actual,
    projectedWorkspacesByWorktree: (
      ...args: Parameters<typeof actual.projectedWorkspacesByWorktree>
    ) => {
      work.workspaceProjections++
      return actual.projectedWorkspacesByWorktree(...args)
    }
  }
})

const WORKSPACES = 1_900
const TABS_PER_WORKSPACE = 2

const key = (n: number): string => `repo-1::/fleet/w${n}`
const leafId = (n: number, t: number): string =>
  `${n.toString(16).padStart(8, '0')}-000${t}-4000-8000-000000000000`

function fleetSession(): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {}
  }
  for (let n = 0; n < WORKSPACES; n++) {
    const tabIds: string[] = []
    session.tabsByWorktree[key(n)] = []
    for (let t = 0; t < TABS_PER_WORKSPACE; t++) {
      const tabId = `t${n}-${t}`
      tabIds.push(tabId)
      session.tabsByWorktree[key(n)].push({
        id: tabId,
        ptyId: `pty-${n}-${t}`,
        worktreeId: key(n),
        title: tabId,
        customTitle: null,
        color: null,
        sortOrder: t,
        createdAt: 1
      })
      session.terminalLayoutsByTabId[tabId] = {
        root: { type: 'leaf', leafId: leafId(n, t) },
        activeLeafId: leafId(n, t),
        expandedLeafId: null,
        ptyIdsByLeafId: { [leafId(n, t)]: `pty-${n}-${t}` }
      }
    }
    session.tabGroups![key(n)] = [
      { id: `g${n}`, worktreeId: key(n), activeTabId: tabIds[0], tabOrder: tabIds }
    ]
  }
  return session
}

describe('TerminalSurfaceIndex at 1,900 workspaces', () => {
  it('projects once per layout write, and never for a read or routing that moved nothing', () => {
    const loaded = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      fleetSession(),
      nameBasedLoadContext()
    )
    let partition = { layout: loaded.layout, desktopView: loaded.desktopView, facts: loaded.facts }
    const reads: WorkspaceLayoutReads = {
      readPartition: () => partition,
      onLayoutOperationCommitted: () => () => {}
    }
    const index = new TerminalSurfaceIndex({
      reads: () => reads,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      homeHostId: () => {
        work.routingReads++
        return LOCAL_EXECUTION_HOST_ID
      },
      generatedTitlesEnabled: () => false,
      onChanged: () => {}
    })
    const counted = (run: () => void): typeof work => {
      work.surfaceProjections = 0
      work.workspaceProjections = 0
      work.routingReads = 0
      run()
      return { ...work }
    }

    expect(index.surfaces().leaves).toHaveLength(WORKSPACES * TABS_PER_WORKSPACE)

    for (let write = 0; write < 5; write++) {
      // A layout write rewrites one workspace and replaces the partition, as a commit does.
      const target = key(write)
      expect(partition.layout.workspaces[target]).toBeDefined()
      partition = {
        ...partition,
        layout: {
          ...partition.layout,
          workspaces: {
            ...partition.layout.workspaces,
            [target]: { ...partition.layout.workspaces[target] }
          }
        }
      }
      const perWrite = counted(() => index.surfaces())
      expect(perWrite.surfaceProjections).toBe(1)
      expect(perWrite.workspaceProjections).toBe(1)
      expect(perWrite.routingReads).toBeLessThanOrEqual(WORKSPACES)
    }

    const reads20 = counted(() => {
      for (let read = 0; read < 20; read++) {
        index.surfaces()
      }
    })
    expect(reads20).toEqual({ surfaceProjections: 0, workspaceProjections: 0, routingReads: 0 })

    // A terminal registering may move a workspace; here routing moved nothing, so nothing projects.
    const reroute = counted(() => {
      index.invalidateRouting()
      index.surfaces()
      index.surfaces()
    })
    expect(reroute.surfaceProjections).toBe(0)
    expect(reroute.workspaceProjections).toBe(0)
    expect(reroute.routingReads).toBeLessThanOrEqual(WORKSPACES)
  })
})
