// A partition whose workspaces tie the ways the Loader and commands read across workspaces, for sliced-vs-whole checks.

import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { CommandOf } from '../../../../shared/workspace-layout/workspace-layout-command-types'

export const key = (n: number): string => `repo-1::/fleet/w${n}`
export const leaf = (n: number): string =>
  `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`

export function addTerminal(
  session: WorkspaceSessionState,
  workspace: string,
  tabId: string,
  leafIds: string[],
  options: { groupId?: string; rowOnly?: boolean } = {}
): void {
  const groupId = options.groupId ?? `group-${tabId}`
  const row = {
    id: tabId,
    ptyId: null,
    worktreeId: workspace,
    title: tabId,
    defaultTitle: tabId,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1_700_000_000_000
  }
  session.tabsByWorktree[workspace] = [...(session.tabsByWorktree[workspace] ?? []), row]
  const [first, second] = leafIds
  session.terminalLayoutsByTabId[tabId] = {
    root: second
      ? {
          type: 'split',
          direction: 'vertical',
          ratio: 0.5,
          first: { type: 'leaf', leafId: first! },
          second: { type: 'leaf', leafId: second }
        }
      : { type: 'leaf', leafId: first! },
    activeLeafId: first!,
    expandedLeafId: null,
    ptyIdsByLeafId: {}
  }
  if (options.rowOnly) {
    return
  }
  session.unifiedTabs![workspace] = [
    ...(session.unifiedTabs![workspace] ?? []),
    {
      id: tabId,
      entityId: tabId,
      contentType: 'terminal',
      label: tabId,
      groupId,
      worktreeId: workspace,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      sortOrder: 0,
      createdAt: 1_700_000_000_000,
      customLabel: null,
      color: null
    }
  ]
  session.tabGroups![workspace] = [
    { id: groupId, worktreeId: workspace, activeTabId: tabId, tabOrder: [tabId] }
  ]
  session.tabGroupLayouts![workspace] = { type: 'leaf', groupId }
}

/** An editor tab on `filePath` in the workspace's first group, with its open-file record. */
export function addEditor(
  session: WorkspaceSessionState,
  workspace: string,
  tabId: string,
  filePath: string,
  options: { preview?: boolean } = {}
): void {
  const [group] = session.tabGroups![workspace]!
  session.unifiedTabs![workspace]!.push({
    id: tabId,
    entityId: filePath,
    contentType: 'editor',
    label: filePath.split('/').pop()!,
    groupId: group!.id,
    worktreeId: workspace,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    sortOrder: 1,
    createdAt: 1_700_000_000_000,
    customLabel: null,
    color: null,
    ...(options.preview ? { isPreview: true } : {})
  })
  group!.tabOrder.push(tabId)
  session.openFilesByWorktree = {
    ...session.openFilesByWorktree,
    [workspace]: [
      ...(session.openFilesByWorktree?.[workspace] ?? []),
      {
        filePath,
        relativePath: filePath.split('/').pop()!,
        worktreeId: workspace,
        language: 'typescript',
        ...(options.preview ? { isPreview: true } : {})
      }
    ]
  }
}

/** Plain workspaces around the ties the Loader and commands read across workspaces. */
export function fleet(): WorkspaceSessionState {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeGroupIdByWorktree: {}
  }
  for (let n = 0; n < 12; n++) {
    addTerminal(session, key(n), `t${n}`, [leaf(n)])
  }
  // A repeated pane id is reminted in the later workspace.
  addTerminal(session, key(20), 't20', [leaf(99)])
  addTerminal(session, key(21), 't21', [leaf(99)])
  // A row listed under two workspaces lives in the one whose tab bar names it.
  addTerminal(session, key(22), 't22', [leaf(22), leaf(122)])
  addTerminal(session, key(23), 't23', [leaf(23)])
  session.tabsByWorktree[key(23)]!.push(session.tabsByWorktree[key(22)]![0]!)
  // A one-pane row listed under two workspaces: withdrawing it must not leave the hidden copy to return.
  addTerminal(session, key(24), 't24', [leaf(24)])
  addTerminal(session, key(25), 't25', [leaf(25)])
  session.tabsByWorktree[key(25)]!.push(session.tabsByWorktree[key(24)]![0]!)
  // A workspace storing the same row twice; the Loader keeps one.
  addTerminal(session, key(26), 't26', [leaf(26)])
  session.tabsByWorktree[key(26)]!.push({ ...session.tabsByWorktree[key(26)]![0]! })
  // A legacy row folded into the tab-bar terminal whose process it claims; the saved selections name it.
  addTerminal(session, key(27), 'tC', [leaf(271)])
  addTerminal(session, key(27), 'tD', [leaf(272)], { rowOnly: true })
  session.tabsByWorktree[key(27)]!.forEach((row) => (row.ptyId = 'pty-27'))
  session.terminalLayoutsByTabId.tC!.ptyIdsByLeafId = { [leaf(271)]: 'pty-27' }
  session.terminalLayoutsByTabId.tD!.ptyIdsByLeafId = { [leaf(272)]: 'pty-27' }
  session.activeTabId = 'tD'
  session.activeTabIdByWorktree = {
    ...session.activeTabIdByWorktree,
    [key(27)]: 'tD',
    // A legacy selection under a key no workspace uses.
    'legacy-key': 'tD'
  }
  // The withdrawn pane holds the slice's only incarnation; another workspace's must survive.
  session.terminalPtyIncarnationsByPaneKey = {
    [`t22:${leaf(122)}`]: 'incarnation-22',
    [`t3:${leaf(3)}`]: 'incarnation-3',
    // A legacy recovery record for a pane no longer in t3's tree; whole loads carry it.
    't3:0': 'legacy-incarnation'
  }
  // A layout no terminal row owns, named only by a tab-bar entry; whole loads carry it.
  session.terminalLayoutsByTabId.orphan = {
    root: { type: 'leaf', leafId: leaf(30) },
    activeLeafId: leaf(30),
    expandedLeafId: null,
    ptyIdsByLeafId: {}
  }
  session.unifiedTabs![key(3)]!.push({
    ...session.unifiedTabs![key(3)]![0]!,
    id: 'orphan',
    entityId: 'orphan'
  })
  // Editor tabs: a pinned file, and a preview a new preview open replaces.
  addTerminal(session, key(50), 't50', [leaf(50)])
  addEditor(session, key(50), 'e50', '/fleet/w50/app.ts')
  addTerminal(session, key(51), 't51', [leaf(51)])
  addEditor(session, key(51), 'e51', '/fleet/w51/peek.ts', { preview: true })
  session.closedTerminalTabTombstonesByTabId = {
    'closed-tab': { closedAt: Date.now(), worktreeId: key(5) }
  }
  return session
}

export const sleptRecord = (workspace: string, tabId: string, leafId: string) => ({
  paneKey: `${tabId}:${leafId}`,
  tabId,
  worktreeId: workspace,
  agent: 'claude' as const,
  providerSession: { key: 'session_id' as const, id: `s-${tabId}` },
  prompt: 'hi',
  state: 'done' as const,
  capturedAt: 1000,
  updatedAt: 1000
})

export const withSleptPane = (
  session: WorkspaceSessionState,
  workspace: string,
  tabId: string,
  leafId: string
): WorkspaceSessionState => ({
  ...session,
  sleepingAgentSessionsByPaneKey: {
    ...session.sleepingAgentSessionsByPaneKey,
    [`${tabId}:${leafId}`]: sleptRecord(workspace, tabId, leafId)
  }
})

/** Two tabs in one group of workspace 30, added once per session. */
export function withPair(session: WorkspaceSessionState): WorkspaceSessionState {
  if (!session.tabGroups![key(30)]) {
    addTerminal(session, key(30), 'p1', [leaf(301)], { groupId: 'pair' })
    addTerminal(session, key(30), 'p2', [leaf(302)], { groupId: 'pair' })
    session.tabGroups![key(30)] = [
      { id: 'pair', worktreeId: key(30), activeTabId: 'p1', tabOrder: ['p1', 'p2'] }
    ]
  }
  return session
}

export const editorOpen = (
  workspace: string,
  filePath: string,
  extra: Partial<CommandOf<'openEditorTab'>> = {}
): CommandOf<'openEditorTab'> => ({
  type: 'openEditorTab',
  workspace,
  fileId: filePath,
  contentType: 'editor',
  file: {
    filePath,
    relativePath: filePath.split('/').pop()!,
    language: 'typescript'
  },
  ...extra
})
