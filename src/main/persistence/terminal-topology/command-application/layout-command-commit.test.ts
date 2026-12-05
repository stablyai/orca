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

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value)) {
      deepFreeze(child)
    }
  }
  return value
}

describe('a tab move between windows (stage 2 group transfer)', () => {
  // The shared layout stream projects a partition only when its session object changes, so every
  // write, including one carrying an ownership commit, must hand it a new session.
  it('writes a new session and leaves the old one untouched, with its commit inside the write', () => {
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: deepFreeze(fleet()),
      workspaceSessionsByHostId: {},
      ui: getDefaultUIState(),
      sshRemotePtyLeases: []
    }
    const context: TerminalTopologyCommitContext = {
      state,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      getSession: () => state.workspaceSession,
      markDirty: () => {},
      editorViews: { heldLayouts: new Map<typeof LOCAL_EXECUTION_HOST_ID, PartitionHeldLayout>() }
    }
    const created = commitLayoutCommand(
      [LOCAL_EXECUTION_HOST_ID],
      { type: 'createTerminalTab', workspace: key(3) },
      context
    )
    expect(created.value.ok).toBe(true)
    const before = deepFreeze(state.workspaceSession)
    const groupId = before.tabGroups?.[key(3)]?.[0]?.id
    expect(groupId).toBeDefined()
    const seen: (readonly string[])[] = []

    const split = commitLayoutCommand(
      [LOCAL_EXECUTION_HOST_ID],
      {
        type: 'splitGroup',
        workspace: key(3),
        tabId: 't3',
        besideGroupId: groupId!,
        direction: 'right'
      },
      context,
      {
        onApplied: (_result, workspace) => {
          seen.push(workspace?.groups.map((g) => g.id) ?? [])
        }
      }
    )

    expect(split.value.ok).toBe(true)
    expect(state.workspaceSession).not.toBe(before)
    expect(state.workspaceSession.tabGroups?.[key(3)]).toHaveLength(2)
    // The commit saw the written layout: the new group beside the old.
    expect(seen).toHaveLength(1)
    expect(seen[0]).toHaveLength(2)
  })

  it('a failed ownership commit vetoes the write: nothing written, the session untouched', () => {
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: deepFreeze(fleet()),
      workspaceSessionsByHostId: {},
      ui: getDefaultUIState(),
      sshRemotePtyLeases: []
    }
    const context: TerminalTopologyCommitContext = {
      state,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      getSession: () => state.workspaceSession,
      markDirty: () => {},
      editorViews: { heldLayouts: new Map<typeof LOCAL_EXECUTION_HOST_ID, PartitionHeldLayout>() }
    }
    const before = state.workspaceSession
    let ran = 0

    const vetoed = commitLayoutCommand(
      [LOCAL_EXECUTION_HOST_ID],
      { type: 'createTerminalTab', workspace: key(3) },
      context,
      {
        onApplied: () => {
          ran += 1
          return false
        }
      }
    )

    expect(ran).toBe(1)
    expect(vetoed).toEqual({ value: { ok: false, code: 'group_set_changed' }, persist: false })
    expect(state.workspaceSession).toBe(before)
  })
})
