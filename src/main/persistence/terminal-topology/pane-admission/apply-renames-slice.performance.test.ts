// Perf contract (scale-audit F1): applyRenamesToSession loaded and re-saved every workspace in the
// partition on every agent auto-generated tab title flush (~187-332 ms at Jinjing scale vs <0.5 ms
// sliced). Renaming K workspaces must load only those workspaces and match a full-partition recompute.

import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import type * as WorkspaceLoad from '../../../../shared/workspace-layout/persistence/workspace-layout-load-workspace'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { patchStoredSession } from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { applyRenamesToSession } from './terminal-pane-admission'

const work = vi.hoisted(() => ({ loads: 0 }))

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

vi.mock(
  '../../../../shared/workspace-layout/persistence/workspace-layout-load-workspace',
  async (importOriginal) => {
    const actual = await importOriginal<typeof WorkspaceLoad>()
    return {
      ...actual,
      loadWorkspace: (...args: Parameters<typeof actual.loadWorkspace>) => {
        work.loads++
        return actual.loadWorkspace(...args)
      }
    }
  }
)

const key = (n: number): string => `repo-1::/fleet/w${n}`
const leaf = (n: number): string => `${n.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`

function fleet(workspaces: number): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {}
  }
  for (let n = 0; n < workspaces; n++) {
    const wt = key(n)
    const tabId = `t${n}`
    session.tabsByWorktree[wt] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: wt,
        title: `Terminal ${n}`,
        defaultTitle: `Terminal ${n}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId: leaf(n) },
      activeLeafId: leaf(n),
      expandedLeafId: null
    }
    session.unifiedTabs![wt] = [
      {
        id: tabId,
        entityId: tabId,
        worktreeId: wt,
        contentType: 'terminal',
        label: `Terminal ${n}`,
        customLabel: null,
        color: null,
        groupId: `g${n}`,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.tabGroups![wt] = [
      { id: `g${n}`, worktreeId: wt, activeTabId: tabId, tabOrder: [tabId] }
    ]
    session.tabGroupLayouts![wt] = { type: 'leaf', groupId: `g${n}` }
  }
  return session
}

function fullRecomputeRenames(
  session: WorkspaceSessionState,
  renames: readonly CommandOf<'renameTab'>[]
): {
  value: { rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[]
  session: WorkspaceSessionState | null
  workspaces: ReadonlySet<string>
} {
  const loaded = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    nameBasedLoadContext()
  )
  let layout = loaded.layout
  const refused: { rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[] = []
  const ctx = { mintId: () => 'unused', mintLeafId: () => 'unused', now: () => 0 }
  for (const rename of renames) {
    const applied = applyLayoutCommand(layout, rename, ctx)
    if (applied.ok) {
      layout = applied.model
    } else {
      refused.push({ rename, code: applied.code })
    }
  }
  const patched =
    layout === loaded.layout
      ? null
      : patchStoredSession(
          session,
          saveWorkspaceLayout(loaded),
          saveWorkspaceLayout({ ...loaded, layout })
        )
  const workspaces = new Set<string>()
  for (const ws of Object.keys(layout.workspaces)) {
    if (loaded.layout.workspaces[ws] !== layout.workspaces[ws]) {
      workspaces.add(ws)
    }
  }
  return {
    value: refused,
    session: patched === session ? null : patched,
    workspaces
  }
}

describe('applyRenamesToSession sliced load perf contract & full-recompute oracle', () => {
  it.each([200, 2_000])('loads only targeted workspaces for a 1-tab rename in %i', (count) => {
    const session = fleet(count)
    work.loads = 0

    const change = applyRenamesToSession(LOCAL_EXECUTION_HOST_ID, session, [
      {
        type: 'renameTab',
        workspace: key(7),
        tabId: 't7',
        title: 'Investigate perf',
        kind: 'generated'
      }
    ])

    expect(change.value).toEqual([])
    expect(change.session).not.toBeNull()
    expect(change.workspaces).toEqual(new Set([key(7)]))
    expect(work.loads).toBe(1)
  })

  it('loads only the distinct targeted workspaces for a multi-workspace batch in 2,000', () => {
    const session = fleet(2_000)
    work.loads = 0

    const change = applyRenamesToSession(LOCAL_EXECUTION_HOST_ID, session, [
      { type: 'renameTab', workspace: key(3), tabId: 't3', title: 'Task A', kind: 'generated' },
      { type: 'renameTab', workspace: key(42), tabId: 't42', title: 'Task B', kind: 'custom' },
      { type: 'renameTab', workspace: key(3), tabId: 'missing', title: 'Nope', kind: 'generated' }
    ])

    expect(change.value).toHaveLength(1)
    expect(change.value[0]?.code).toBe('tab_not_found')
    expect(change.workspaces).toEqual(new Set([key(3), key(42)]))
    expect(work.loads).toBe(2)
  })

  it('matches a full-partition recompute oracle across sequential, mixed, and no-op batches', () => {
    const initial = fleet(40)
    const batches: CommandOf<'renameTab'>[][] = [
      [
        {
          type: 'renameTab',
          workspace: key(1),
          tabId: 't1',
          title: 'Auto title',
          kind: 'generated'
        },
        {
          type: 'renameTab',
          workspace: key(2),
          tabId: 't2',
          title: 'Custom title',
          kind: 'custom'
        },
        {
          type: 'renameTab',
          workspace: key(3),
          tabId: 'ghost',
          title: 'Missing',
          kind: 'generated'
        }
      ],
      // Re-applying identical generated title is a no-op
      [
        {
          type: 'renameTab',
          workspace: key(1),
          tabId: 't1',
          title: 'Auto title',
          kind: 'generated'
        }
      ],
      // Clearing custom title & updating generated title on warm refs cache
      [
        { type: 'renameTab', workspace: key(2), tabId: 't2', title: null, kind: 'custom' },
        {
          type: 'renameTab',
          workspace: key(1),
          tabId: 't1',
          title: 'Updated title',
          kind: 'generated'
        }
      ]
    ]

    let slicedSession = initial
    let fullSession = initial
    for (const batch of batches) {
      const sliced = applyRenamesToSession(LOCAL_EXECUTION_HOST_ID, slicedSession, batch)
      const expected = fullRecomputeRenames(fullSession, batch)
      expect(sliced.value).toEqual(expected.value)
      expect(sliced.workspaces).toEqual(expected.workspaces)
      expect(sliced.session).toEqual(expected.session)
      if (sliced.session) {
        slicedSession = sliced.session
      }
      if (expected.session) {
        fullSession = expected.session
      }
    }
  })
})
