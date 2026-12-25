import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { PartitionHeldLayout } from '../../loading-store/workspace-sessions/held-layouts'
import { addTerminal, fleet, key, leaf } from '../pane-admission/pane-admission-slice.test-fixture'
import type { TerminalTopologyCommitContext } from '../terminal-topology-commit'
import { commitLayoutCommand } from './layout-command-commit'

describe('commitLayoutCommand', () => {
  it('moves the last live chat pane and its records together or rolls everything back', () => {
    const before = fleet()
    const workspace = key(3)
    const moved = leaf(3)
    const anchor = leaf(300)
    addTerminal(before, workspace, 'destination', [anchor], { groupId: 'group-t3' })
    before.tabGroups![workspace]![0]!.tabOrder.unshift('t3')
    const sourceKey = `t3:${moved}`
    const targetKey = `destination:${moved}`
    Object.assign(before.terminalLayoutsByTabId.t3!, {
      chatLeafId: moved,
      ptyIdsByLeafId: { [moved]: 'agent' },
      titlesByLeafId: { [moved]: 'Review' },
      buffersByLeafId: { [moved]: 'history' }
    })
    before.terminalLayoutsByTabId.destination!.ptyIdsByLeafId = { [anchor]: 'shell' }
    before.remoteSessionIdsByTabId = { t3: 'agent', destination: 'shell' }
    before.terminalPtyIncarnationsByPaneKey = { [sourceKey]: 'incarnation' }
    const state: TerminalTopologyCommitContext['state'] = {
      workspaceSession: deepFreeze(before),
      workspaceSessionsByHostId: {},
      ui: { ...getDefaultUIState(), activityClearedAtByPaneKey: { [sourceKey]: 10 } },
      sshRemotePtyLeases: []
    }
    const context: TerminalTopologyCommitContext = {
      state,
      hostIds: () => [LOCAL_EXECUTION_HOST_ID],
      getSession: () => state.workspaceSession,
      markDirty: () => {}
    }
    const command: LayoutCommand = {
      type: 'movePaneToTab',
      workspace,
      tabId: 't3',
      leafId: moved,
      expectedPtyId: 'agent',
      targetTabId: 'destination',
      targetLeafId: anchor,
      side: 'bottom'
    }
    const hosts = [LOCAL_EXECUTION_HOST_ID] as const
    const stale = commitLayoutCommand(hosts, { ...command, expectedPtyId: 'old' }, context)
    expect(stale.value).toEqual({ ok: false, code: 'pty_mismatch' })
    const conflict = structuredClone(before)
    conflict.terminalLayoutsByTabId.destination!.chatLeafId = anchor
    const refused = commitLayoutCommand([...hosts, 'ssh:relay'], command, {
      ...context,
      getSession: (id) => (id === 'ssh:relay' ? conflict : before)
    })
    expect(refused.value).toEqual({ ok: false, code: 'pane_structure_changed' })
    expect(state.workspaceSession).toBe(before)
    expect(state.ui.activityClearedAtByPaneKey).toEqual({ [sourceKey]: 10 })
    const move = commitLayoutCommand(hosts, command, context)
    expect(move.value.ok).toBe(true)
    const after = state.workspaceSession
    expect(after.terminalLayoutsByTabId.t3).toBeUndefined()
    expect(after.tabGroups?.[workspace]?.[0]?.tabOrder).toEqual(['destination'])
    expect(after.terminalLayoutsByTabId.destination).toMatchObject({
      root: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', leafId: anchor },
        second: { type: 'leaf', leafId: moved }
      },
      chatLeafId: moved,
      ptyIdsByLeafId: { [anchor]: 'shell', [moved]: 'agent' },
      titlesByLeafId: { [moved]: 'Review' },
      buffersByLeafId: { [moved]: 'history' }
    })
    expect(after.terminalPtyIncarnationsByPaneKey).toEqual({ [targetKey]: 'incarnation' })
    expect(after.remoteSessionIdsByTabId).toEqual({ destination: 'shell' })
    expect(state.ui.activityClearedAtByPaneKey).toEqual({ [targetKey]: 10 })
    move.rollback?.()
    expect(state.workspaceSession).toBe(before)
    expect(state.ui.activityClearedAtByPaneKey).toEqual({ [sourceKey]: 10 })
  })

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
