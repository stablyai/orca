// An empty split group lives in main's memory only: a profile an older build reads never holds one.
import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  asLoaded,
  build,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { heldLayoutLoadContext } from '../../loading-store/workspace-sessions/held-layouts'
import { applyCommandToSession } from './terminal-pane-admission'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

const leaf = (n: number) => `00000000-0000-4000-8000-00000000000${n}`

function sessionWithTerminals(count: number): { session: WorkspaceSessionState; groupId: string } {
  const commands: LayoutCommand[] = Array.from({ length: count }, (_, index) => ({
    type: 'createTerminalTab',
    workspace: WS,
    tabId: `tab-${index}`,
    leafId: leaf(index + 1)
  }))
  const { model } = build(testContext(), commands)
  return {
    session: saveWorkspaceLayout(asLoaded(model)),
    groupId: model.workspaces[WS]!.groups[0]!.id
  }
}

function savedGroups(session: WorkspaceSessionState) {
  return {
    groups: (session.tabGroups?.[WS] ?? []).map((group) => group.id),
    tree: session.tabGroupLayouts?.[WS]
  }
}

describe('empty split groups', () => {
  it('are never saved, and later commands keep them in memory', () => {
    const { session, groupId } = sessionWithTerminals(1)
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      {}
    )
    expect(created.value).toEqual({ ok: true, result: { groupId: 'empty-1' } })
    const afterCreate = created.session ?? session
    // What an older build reads: only the group with tabs, and a tree naming only it.
    expect(savedGroups(afterCreate)).toEqual({
      groups: [groupId],
      tree: { type: 'leaf', groupId }
    })
    expect(
      loadWorkspaceLayoutWithoutReport(
        LOCAL_EXECUTION_HOST_ID,
        afterCreate,
        nameBasedLoadContext()
      ).layout.workspaces[WS]!.groups.map((group) => group.id)
    ).toEqual([groupId])
    expect(created.views?.[WS]?.emptyGroups?.groupIds).toEqual(['empty-1'])

    const renamed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      afterCreate,
      { type: 'renameTab', workspace: WS, tabId: 'tab-0', kind: 'custom', title: 'build' },
      created.views
    )
    expect(renamed.value.ok).toBe(true)
    expect(savedGroups(renamed.session ?? afterCreate).groups).toEqual([groupId])
    expect(renamed.views?.[WS]?.emptyGroups?.groupIds).toEqual(['empty-1'])
  })

  it('are dropped once another writer changed the saved groups they were split from', () => {
    const { session, groupId } = sessionWithTerminals(2)
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      {}
    )
    // An older build split the second terminal off on its own; the held tree no longer matches.
    const split = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, created.session ?? session, {
      type: 'splitGroup',
      workspace: WS,
      tabId: 'tab-1',
      besideGroupId: groupId,
      direction: 'down'
    })
    const olderWrite = split.session!
    const loaded = loadWorkspaceLayoutWithoutReport(LOCAL_EXECUTION_HOST_ID, olderWrite, {
      ...nameBasedLoadContext(),
      ...heldLayoutLoadContext(created.views)
    })
    const groups = loaded.layout.workspaces[WS]!.groups
    expect(groups).toHaveLength(2)
    expect(groups.every((group) => group.tabOrder.length > 0)).toBe(true)
  })

  it('keep a lone chooser once the last tab beside it closes', () => {
    const { session, groupId } = sessionWithTerminals(1)
    const created = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: groupId, direction: 'right' }
      },
      {}
    )
    const closed = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      created.session ?? session,
      { type: 'closeTabs', workspace: WS, tabIds: ['tab-0'] },
      created.views
    )
    expect(closed.value.ok).toBe(true)
    const saved = closed.session!
    expect(savedGroups(saved).groups).toEqual([])
    const loaded = loadWorkspaceLayoutWithoutReport(LOCAL_EXECUTION_HOST_ID, saved, {
      ...nameBasedLoadContext(),
      ...heldLayoutLoadContext(closed.views)
    })
    expect(loaded.layout.workspaces[WS]?.groups).toEqual([{ id: 'empty-1', tabOrder: [] }])
  })
})
