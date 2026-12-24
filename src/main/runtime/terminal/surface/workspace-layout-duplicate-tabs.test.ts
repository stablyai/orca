import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { LayoutEditorView } from '../../../../shared/workspace-layout/editor-tabs/layout-editor-view'
import { diffJsonValues } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import {
  addWorkspace,
  emptySession,
  GIT_KEY,
  leaf,
  SSH_KEY
} from '../../../../shared/workspace-layout/persistence/workspace-layout-session.test-fixture'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { patchBesideOverlay } from './workspace-layout-held-view-overlay'
import {
  runtimeLayoutLoadContext,
  WorkspaceLayoutProjection,
  type ProjectionStore
} from './workspace-layout-projection'

const APP = '/Users/dev/orca/app.ts'
const file = { filePath: APP, relativePath: 'app.ts', language: 'typescript' }
const diffView: LayoutEditorView = { view: { mode: 'diff', diffSource: 'unstaged' }, file }
const conflictView: LayoutEditorView = { view: { mode: 'conflict-review' }, file }

function project(session: WorkspaceSessionState, views: Record<string, LayoutEditorView>) {
  const store: ProjectionStore = {
    getWorkspaceSession: () => session,
    getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
    getHeldLayouts: () => ({ [GIT_KEY]: { views } })
  }
  const loaded = new WorkspaceLayoutProjection({
    store: () => store,
    homeHostId: () => LOCAL_EXECUTION_HOST_ID
  }).loaded(LOCAL_EXECUTION_HOST_ID, true)!
  const oracle = loadWorkspaceLayoutWithoutReport(
    LOCAL_EXECUTION_HOST_ID,
    session,
    runtimeLayoutLoadContext(store, LOCAL_EXECUTION_HOST_ID)
  )
  expect(diffJsonValues('workspaces', loaded.layout.workspaces, oracle.layout.workspaces)).toEqual(
    []
  )
  expect(diffJsonValues('desktopView', loaded.desktopView, oracle.desktopView)).toEqual([])
  const workspace = loaded.layout.workspaces[GIT_KEY]!
  return {
    workspaces: loaded.layout.workspaces,
    panes: loaded.desktopView.panes,
    tabs: workspace.tabs.map((tab) => [tab.id, tab.kind]),
    tabOrder: workspace.groups[0]?.tabOrder,
    viewed: Object.keys(workspace.editorViews ?? {}),
    groupView: loaded.desktopView.groups[GIT_KEY]?.g,
    labels: Object.keys(loaded.facts.tabLabels[GIT_KEY] ?? {})
  }
}

describe('runtime overlay of duplicate editor-family tabs', () => {
  it('drops a stale diff tab that sorts before the live one', () => {
    const session = addWorkspace(emptySession(), GIT_KEY, [
      {
        id: 'g',
        activeTabId: 'live',
        tabs: [
          { id: 'stale', kind: 'diff', entityId: 'diff::app.ts' },
          { id: 'live', kind: 'diff', entityId: 'diff::app.ts' }
        ]
      }
    ])
    expect(project(session, { live: diffView })).toMatchObject({
      tabs: [['live', 'diff']],
      tabOrder: ['live'],
      viewed: ['live'],
      groupView: { activeTabId: 'live' },
      labels: ['live']
    })
  })

  it('drops a lone viewless diff tab even when its path matches a saved edit file', () => {
    const session = addWorkspace(emptySession(), GIT_KEY, [
      {
        id: 'g',
        activeTabId: 'editor',
        tabs: [
          { id: 'editor', kind: 'editor', entityId: APP },
          { id: 'stale', kind: 'diff', entityId: APP }
        ]
      }
    ])
    session.openFilesByWorktree = { [GIT_KEY]: [{ ...file, worktreeId: GIT_KEY }] }
    expect(project(session, {})).toMatchObject({
      tabs: [['editor', 'editor']],
      tabOrder: ['editor'],
      viewed: []
    })
  })

  it('folds viewed copies within a content type and never across them', () => {
    const session = addWorkspace(emptySession(), GIT_KEY, [
      {
        id: 'g',
        activeTabId: 'diff-2',
        recent: ['conflict-2', 'diff-2'],
        tabs: [
          { id: 'editor', kind: 'editor', entityId: APP },
          { id: 'diff-1', kind: 'diff', entityId: APP },
          { id: 'diff-2', kind: 'diff', entityId: APP },
          { id: 'conflict-1', kind: 'conflict-review', entityId: APP },
          { id: 'conflict-2', kind: 'conflict-review', entityId: APP }
        ]
      }
    ])
    expect(
      project(session, {
        'diff-1': diffView,
        'diff-2': diffView,
        'conflict-1': conflictView,
        'conflict-2': conflictView
      })
    ).toMatchObject({
      tabs: [
        ['editor', 'editor'],
        ['diff-1', 'diff'],
        ['conflict-1', 'conflict-review']
      ],
      tabOrder: ['editor', 'diff-1', 'conflict-1'],
      groupView: { activeTabId: 'diff-1', recentTabIds: ['conflict-1', 'diff-1'] },
      labels: ['editor', 'diff-1', 'conflict-1']
    })
  })

  it('keeps an editor tab whose id an earlier pruned stale diff repeats', () => {
    const session = addWorkspace(emptySession(), GIT_KEY, [
      {
        id: 'g',
        tabs: [
          { id: 'shared', kind: 'diff', entityId: 'diff::app.ts' },
          { id: 'shared', kind: 'editor', entityId: 'notes.md' },
          { id: 'live', kind: 'diff', entityId: 'diff::app.ts' }
        ]
      }
    ])
    expect(project(session, { live: diffView }).tabs).toEqual([
      ['shared', 'editor'],
      ['live', 'diff']
    ])
  })

  it('matches full load when a workspace has both a colliding tab id and a leaf id shared with another workspace', () => {
    const session = addWorkspace(emptySession(), SSH_KEY, [
      { id: 'g-other', tabs: [{ id: 'other', leaves: [[leaf(1), 'pty-other']] }] }
    ])
    addWorkspace(session, GIT_KEY, [
      {
        id: 'g',
        tabs: [
          { id: 'term', leaves: [[leaf(1), 'pty-term']] },
          { id: 'shared', kind: 'diff', entityId: 'diff::app.ts' },
          { id: 'shared', kind: 'editor', entityId: 'notes.md' },
          { id: 'live', kind: 'diff', entityId: 'diff::app.ts' }
        ]
      }
    ])
    const { tabs, workspaces } = project(session, { live: diffView })
    expect(tabs).toEqual([
      ['term', 'terminal'],
      ['shared', 'editor'],
      ['live', 'diff']
    ])
    expect(Object.keys(workspaces[SSH_KEY]!.leaves ?? {})).toEqual([leaf(1)])
    expect(Object.keys(workspaces[GIT_KEY]!.leaves ?? {})).not.toContain(leaf(1))
  })

  it('resolves colliding tab ids before choosing duplicate-fold targets', () => {
    const session = addWorkspace(emptySession(), GIT_KEY, [
      {
        id: 'g',
        tabs: [
          { id: 'x', kind: 'editor', entityId: 'notes.md' },
          { id: 'x', kind: 'diff', entityId: 'diff::app.ts' },
          { id: 'y', kind: 'diff', entityId: 'diff::app.ts' }
        ]
      }
    ])
    expect(project(session, { x: diffView, y: diffView })).toMatchObject({
      tabs: [
        ['x', 'editor'],
        ['y', 'diff']
      ],
      tabOrder: ['x', 'y']
    })
  })

  it('carries reloaded desktopView.panes across collision reloads while preserving unrelated terminals', () => {
    const session = addWorkspace(emptySession(), SSH_KEY, [
      { id: 'g-other', tabs: [{ id: 'other', leaves: [[leaf(1), 'pty-other']] }] }
    ])
    addWorkspace(session, GIT_KEY, [
      { id: 'g', tabs: [{ id: 'term', leaves: [[leaf(2), 'pty-term']] }] }
    ])
    const store: ProjectionStore = {
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
      getHeldLayouts: () => ({})
    }
    const base = loadWorkspaceLayoutWithoutReport(
      LOCAL_EXECUTION_HOST_ID,
      session,
      runtimeLayoutLoadContext(store, LOCAL_EXECUTION_HOST_ID)
    )
    const reloadedLeaf = leaf(99)
    const sliceLoaded = {
      ...base,
      desktopView: {
        ...base.desktopView,
        panes: { term: { activeLeafId: reloadedLeaf, expandedLeafId: null } }
      }
    }
    const patched = patchBesideOverlay(
      base,
      GIT_KEY,
      { workspace: base.layout.workspaces[GIT_KEY]!, sliceLoaded },
      {}
    )
    expect(patched.panes?.['term']?.activeLeafId).toBe(reloadedLeaf)
    expect(patched.panes?.['other']?.activeLeafId).toBe(leaf(1))
  })

  it('ignores terminal entries with missing backing rows when choosing id winners and fold targets', () => {
    const session = addWorkspace(emptySession(), GIT_KEY, [
      {
        id: 'g',
        tabs: [
          { id: 'x', kind: 'editor', entityId: 'notes.md' },
          { id: 'y', kind: 'editor', entityId: 'notes.md' }
        ]
      }
    ])
    session.unifiedTabs![GIT_KEY] = [
      {
        id: 'x',
        entityId: 'missing-row',
        groupId: 'g',
        worktreeId: GIT_KEY,
        contentType: 'terminal',
        label: 'Missing Terminal',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      },
      ...session.unifiedTabs![GIT_KEY]!
    ]
    expect(project(session, {})).toMatchObject({
      tabs: [['x', 'editor']],
      tabOrder: ['x']
    })
  })

  it('ignores terminal rows canonically owned by another workspace when folding viewed diff copies', () => {
    const session = addWorkspace(emptySession(), SSH_KEY, [
      { id: 'g-other', tabs: [{ id: 'r', leaves: [[leaf(1), 'pty-other']] }] }
    ])
    addWorkspace(session, GIT_KEY, [
      {
        id: 'g',
        tabs: [
          { id: 'x', kind: 'diff', entityId: 'diff::app.ts' },
          { id: 'y', kind: 'diff', entityId: 'diff::app.ts' }
        ]
      }
    ])
    // Seed a duplicate raw row 'r' in GIT_KEY whose canonical owner is SSH_KEY, plus terminal(x, r) before diff(x, D).
    session.tabsByWorktree[GIT_KEY] = [
      {
        id: 'r',
        ptyId: 'pty-other',
        worktreeId: GIT_KEY,
        title: 'Stolen Row',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    session.unifiedTabs![GIT_KEY] = [
      {
        id: 'x',
        entityId: 'r',
        groupId: 'g',
        worktreeId: GIT_KEY,
        contentType: 'terminal',
        label: 'Stolen Terminal',
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      },
      ...session.unifiedTabs![GIT_KEY]!
    ]
    expect(project(session, { x: diffView, y: diffView })).toMatchObject({
      tabs: [['x', 'diff']],
      tabOrder: ['x'],
      viewed: ['x']
    })
  })
})
