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
import { tieWorkspaces } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { hasPendingSessionPatchDeltaFor } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { loadWholePartition, reloadWorkspaces } from './workspace-layout-partition-reload'
import {
  MAX_PARTIAL_RELOAD_DELTA_CHAIN,
  partialReloadDeltaLogSize,
  partialReloadKeysBetween
} from './workspace-layout-partition-merge'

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

it('matches a whole load across a multi-command sequence and preserves subsumed-row active tab redirection', () => {
  let session = fleet()
  // Seed partition-wide view and record maps plus a subsumed duplicate row redirected in activeTabIdByWorktree.
  const canonicalRow = session.tabsByWorktree[key(1)]![0]!
  const canonicalPty =
    session.terminalLayoutsByTabId[canonicalRow.id]!.ptyIdsByLeafId?.[leaf(1)] ?? 'pty-subsumed'
  session = {
    ...session,
    tabsByWorktree: {
      ...session.tabsByWorktree,
      [key(1)]: [
        ...session.tabsByWorktree[key(1)]!,
        { ...canonicalRow, id: 'stale-row-1', ptyId: canonicalPty }
      ]
    },
    terminalLayoutsByTabId: {
      ...session.terminalLayoutsByTabId,
      [canonicalRow.id]: {
        ...session.terminalLayoutsByTabId[canonicalRow.id]!,
        ptyIdsByLeafId: { [leaf(1)]: canonicalPty }
      },
      'stale-row-1': {
        root: { type: 'leaf', leafId: leaf(900) },
        activeLeafId: leaf(900),
        expandedLeafId: null,
        ptyIdsByLeafId: { [leaf(900)]: canonicalPty }
      }
    },
    activeTabId: 'stale-row-1',
    activeTabIdByWorktree: { [key(1)]: 'stale-row-1', [key(3)]: 't3' },
    activeFileIdByWorktree: { [key(1)]: null, [key(3)]: null },
    lastVisitedAtByWorktreeId: { [key(1)]: 100, [key(3)]: 200 },
    defaultTerminalTabsAppliedByWorktreeId: { [key(1)]: true, [key(3)]: true }
  }
  let current = whole(session)
  const sequence: LayoutCommand[] = [
    {
      type: 'splitPane',
      workspace: key(3),
      tabId: 't3',
      leafId: leaf(3),
      newLeafId: leaf(950),
      direction: 'vertical'
    },
    { type: 'renameTab', workspace: key(3), tabId: 't3', kind: 'custom', title: 'Renamed' },
    { type: 'closePane', workspace: key(3), tabId: 't3', leafId: leaf(950) },
    { type: 'createTerminalTab', workspace: key(4), tabId: 't4-new', leafId: leaf(951) }
  ]
  for (const command of sequence) {
    const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command)
    expect(change.session).not.toBeNull()
    session = change.session!
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      current,
      session,
      new Set(change.workspaces ?? []),
      nameBasedLoadContext()
    )
    expect(reloaded).not.toBeNull()
    current = reloaded!.load
    const expected = whole(session).loaded
    expect(Object.keys(current.loaded.layout.workspaces)).toEqual(
      Object.keys(expected.layout.workspaces)
    )
    expect(current.loaded.layout.workspaces).toEqual(expected.layout.workspaces)
    expect(current.loaded.desktopView).toEqual(expected.desktopView)
    expect(current.loaded.desktopView.activeTabId).toBe(canonicalRow.id)
    expect(current.loaded.desktopView.activeTabIdByWorktree?.[key(1)]).toBe(canonicalRow.id)
  }
})

it('keeps partial reload and session patch delta chains bounded after 40 writes', () => {
  let session = fleet()
  let current = whole(session)
  const sessions: WorkspaceSessionState[] = [session]
  const loads = [current.loaded]

  for (let step = 1; step <= 40; step++) {
    const idx = step % 12
    const change = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
      type: 'renameTab',
      workspace: key(idx),
      tabId: `t${idx}`,
      kind: 'custom',
      title: `Step ${step}`
    })
    expect(change.session).not.toBeNull()
    session = change.session!
    sessions.push(session)
    const reloaded = reloadWorkspaces(
      LOCAL_EXECUTION_HOST_ID,
      current,
      session,
      new Set(change.workspaces ?? []),
      nameBasedLoadContext()
    )
    expect(reloaded).not.toBeNull()
    current = reloaded!.load
    loads.push(current.loaded)
  }

  const latestLoad = loads[40]!
  expect(partialReloadDeltaLogSize(latestLoad)).toBe(MAX_PARTIAL_RELOAD_DELTA_CHAIN)
  expect(partialReloadKeysBetween(loads[0]!, latestLoad)).toBeNull()
  expect(
    partialReloadKeysBetween(loads[40 - MAX_PARTIAL_RELOAD_DELTA_CHAIN - 1]!, latestLoad)
  ).toBeNull()
  const recentKeys = partialReloadKeysBetween(
    loads[40 - MAX_PARTIAL_RELOAD_DELTA_CHAIN]!,
    latestLoad
  )
  expect(recentKeys).not.toBeNull()
  expect(recentKeys!.size).toBe(MAX_PARTIAL_RELOAD_DELTA_CHAIN)

  // Single-slot pending session patch delta never retains earlier sessions, and clears once consumed.
  const latestSession = sessions[40]!
  for (let i = 0; i < 40; i++) {
    expect(hasPendingSessionPatchDeltaFor(sessions[i]!)).toBe(false)
  }
  expect(hasPendingSessionPatchDeltaFor(latestSession)).toBe(true)
  expect(tieWorkspaces([latestSession], [key(40 % 12)], [])).not.toBeNull()
  expect(hasPendingSessionPatchDeltaFor(latestSession)).toBe(false)
  // Two consecutive commands overwrite the single slot without chaining.
  const step41 = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, latestSession, {
    type: 'renameTab',
    workspace: key(3),
    tabId: 't3',
    kind: 'custom',
    title: 'Step 41'
  }).session!
  expect(hasPendingSessionPatchDeltaFor(step41)).toBe(true)
  const step42 = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, step41, {
    type: 'renameTab',
    workspace: key(4),
    tabId: 't4',
    kind: 'custom',
    title: 'Step 42'
  }).session!
  expect(hasPendingSessionPatchDeltaFor(step41)).toBe(false)
  expect(hasPendingSessionPatchDeltaFor(step42)).toBe(true)
  expect(tieWorkspaces([step42], [key(4)], [])).not.toBeNull()
  expect(hasPendingSessionPatchDeltaFor(step42)).toBe(false)
})
