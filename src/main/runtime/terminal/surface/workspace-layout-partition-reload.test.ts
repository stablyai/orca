// Reloading only the written workspaces must give what a whole-partition load gives, or main publishes stale layout.

import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import {
  fleet,
  key,
  leaf
} from '../../../persistence/terminal-topology/pane-admission/pane-admission-slice.test-fixture'
import { loadWholePartition, reloadWorkspaces } from './workspace-layout-partition-reload'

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
  // A new workspace listed first reorders the partition; a key the slice cannot load makes the reload bail.
  const next = {
    ...session,
    openFilesByWorktree: { [key(50)]: [], ...session.openFilesByWorktree }
  }
  const reloaded = reloadWorkspaces(
    LOCAL_EXECUTION_HOST_ID,
    load,
    next,
    new Set([key(50), 'no-such-workspace']),
    nameBasedLoadContext()
  )
  expect(reloaded).toBeNull()
  expect(load.refs!.rank).toBe(rank)
  expect([...load.refs!.rank]).toEqual(order)
})
