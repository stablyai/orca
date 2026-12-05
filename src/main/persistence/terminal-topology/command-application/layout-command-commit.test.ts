import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { PartitionHeldLayout } from '../../loading-store/workspace-sessions/held-layouts'
import { fleet, key, leaf } from '../pane-admission/pane-admission-slice.test-fixture'
import type { TerminalTopologyCommitContext } from '../terminal-topology-commit'
import { commitLayoutCommand } from './layout-command-commit'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

describe('commitLayoutCommand', () => {
  it('a command that leaves the model unchanged writes, publishes and reloads nothing', () => {
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: fleet(),
      workspaceSessionsByHostId: {},
      ui: getDefaultUIState(),
      sshRemotePtyLeases: []
    }
    const layoutEditorViews = new Map<typeof LOCAL_EXECUTION_HOST_ID, PartitionHeldLayout>()
    const context: TerminalTopologyCommitContext = {
      state,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      getSession: () => state.workspaceSession,
      markDirty: () => {},
      editorViews: { heldLayouts: layoutEditorViews }
    }
    const grid: LayoutCommand = {
      type: 'setPaneGrid',
      workspace: key(3),
      tabId: 't3',
      leafId: leaf(3),
      grid: { cols: 100, rows: 30 }
    }
    const first = commitLayoutCommand([LOCAL_EXECUTION_HOST_ID], grid, context)
    expect(first.value.ok).toBe(true)
    expect(first.writtenWorkspaces?.get(LOCAL_EXECUTION_HOST_ID)).toEqual(new Set([key(3)]))
    const session = state.workspaceSession
    const views = layoutEditorViews.get(LOCAL_EXECUTION_HOST_ID)

    const again = commitLayoutCommand([LOCAL_EXECUTION_HOST_ID], grid, context)

    expect(again).toEqual({ value: first.value, persist: false })
    expect(state.workspaceSession).toBe(session)
    expect(layoutEditorViews.get(LOCAL_EXECUTION_HOST_ID)).toBe(views)
  })
})
