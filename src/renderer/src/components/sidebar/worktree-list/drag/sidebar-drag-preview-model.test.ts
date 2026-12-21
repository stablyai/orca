import { describe, expect, it } from 'vitest'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../../../shared/repository/appearance/repo-badge-color'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  resolveDragPreviewLabel,
  resolveWorkspaceDragPreviewBadges,
  selectDragPreviewEntries,
  type SidebarDragPreviewEntry
} from './sidebar-drag-preview-model'

function botEntry(id: string): SidebarDragPreviewEntry<string> {
  return { id, kind: 'bot', data: id }
}

function groupEntry(id: string): SidebarDragPreviewEntry<string> {
  return { id, kind: 'group', data: id }
}

function workspaceEntry(id: string, projectKey: string): SidebarDragPreviewEntry<string> {
  return { id, kind: 'workspace', projectKey, data: id }
}

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'displayName'>): Repo {
  return {
    path: `/repos/${overrides.id}`,
    badgeColor: DEFAULT_REPO_BADGE_COLOR,
    addedAt: 1,
    ...overrides
  }
}

function makeWorktree(overrides: Partial<Worktree> & Pick<Worktree, 'id' | 'repoId'>): Worktree {
  return {
    path: `/wt/${overrides.id}`,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: overrides.id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function makeFolderWorkspace(
  overrides: Partial<FolderWorkspace> & Pick<FolderWorkspace, 'id' | 'projectGroupId' | 'name'>
): FolderWorkspace {
  return {
    folderPath: `/folders/${overrides.id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('selectDragPreviewEntries', () => {
  it('returns only the pressed entry for single-item drags', () => {
    const pressed = botEntry('bot-1')
    expect(selectDragPreviewEntries(pressed, [pressed])).toEqual([pressed])
  })

  it('caps multi-bot selections at 3 faces with the pressed bot first and deduplicates ids', () => {
    const pressed = botEntry('bot-3')
    const selected = [
      botEntry('bot-1'),
      botEntry('bot-2'),
      botEntry('bot-3'),
      botEntry('bot-4'),
      botEntry('bot-5')
    ]
    expect(selectDragPreviewEntries(pressed, selected).map((entry) => entry.id)).toEqual([
      'bot-3',
      'bot-1',
      'bot-2'
    ])
  })

  it('preserves each item kind in mixed bot and group chat selections', () => {
    const pressed = botEntry('bot-1')
    const selected = [botEntry('bot-1'), groupEntry('group-ops'), botEntry('bot-2')]
    expect(
      selectDragPreviewEntries(pressed, selected).map((entry) => ({
        id: entry.id,
        kind: entry.kind
      }))
    ).toEqual([
      { id: 'bot-1', kind: 'bot' },
      { id: 'group-ops', kind: 'group' },
      { id: 'bot-2', kind: 'bot' }
    ])
  })

  it('prioritizes distinct projects for multi-workspace drags before repeating a project badge', () => {
    const pressed = workspaceEntry('wt-a1', 'repo-a')
    const selected = [
      workspaceEntry('wt-a1', 'repo-a'),
      workspaceEntry('wt-a2', 'repo-a'),
      workspaceEntry('wt-a3', 'repo-a'),
      workspaceEntry('wt-b1', 'repo-b'),
      workspaceEntry('wt-c1', 'repo-c')
    ]
    expect(
      selectDragPreviewEntries(pressed, selected).map((entry) => ({
        id: entry.id,
        projectKey: entry.projectKey
      }))
    ).toEqual([
      { id: 'wt-a1', projectKey: 'repo-a' },
      { id: 'wt-b1', projectKey: 'repo-b' },
      { id: 'wt-c1', projectKey: 'repo-c' }
    ])
  })

  it('fills up to 3 faces when all dragged workspaces belong to the same project', () => {
    const pressed = workspaceEntry('wt-1', 'repo-a')
    const selected = [
      workspaceEntry('wt-1', 'repo-a'),
      workspaceEntry('wt-2', 'repo-a'),
      workspaceEntry('wt-3', 'repo-a'),
      workspaceEntry('wt-4', 'repo-a'),
      workspaceEntry('wt-5', 'repo-a')
    ]
    expect(selectDragPreviewEntries(pressed, selected).map((entry) => entry.id)).toEqual([
      'wt-1',
      'wt-2',
      'wt-3'
    ])
  })
})

describe('resolveDragPreviewLabel', () => {
  it('returns the item title when dragging a single item', () => {
    expect(
      resolveDragPreviewLabel({
        entries: [botEntry('bot-1')],
        totalCount: 1,
        singleTitle: 'Release Notes'
      })
    ).toEqual({ kind: 'single', title: 'Release Notes' })
  })

  it('returns typed counts for homogeneous bots, groups, and workspaces', () => {
    expect(
      resolveDragPreviewLabel({
        entries: [botEntry('b1'), botEntry('b2')],
        totalCount: 5,
        singleTitle: 'Release Notes'
      })
    ).toEqual({ kind: 'count', noun: 'bot', count: 5 })

    expect(
      resolveDragPreviewLabel({
        entries: [groupEntry('g1'), groupEntry('g2')],
        totalCount: 2,
        singleTitle: 'Ops Standup'
      })
    ).toEqual({ kind: 'count', noun: 'group', count: 2 })

    expect(
      resolveDragPreviewLabel({
        entries: [workspaceEntry('w1', 'r1'), workspaceEntry('w2', 'r2')],
        totalCount: 5,
        singleTitle: 'main'
      })
    ).toEqual({ kind: 'count', noun: 'workspace', count: 5 })
  })

  it('returns the generic item noun for mixed bot and group chat drags', () => {
    expect(
      resolveDragPreviewLabel({
        entries: [botEntry('b1'), groupEntry('g1'), botEntry('b2')],
        totalCount: 3,
        singleTitle: 'Release Notes'
      })
    ).toEqual({ kind: 'count', noun: 'item', count: 3 })
  })
})

describe('resolveWorkspaceDragPreviewBadges', () => {
  it('resolves distinct project badges for repos and folder/home icons for folder workspaces', () => {
    const repos = [
      makeRepo({ id: 'repo-api', displayName: 'api-server', addedAt: 1 }),
      makeRepo({ id: 'repo-web', displayName: 'billing-web', addedAt: 2 }),
      makeRepo({
        id: 'repo-docs',
        displayName: 'docs-site',
        addedAt: 3,
        repoIcon: { type: 'emoji', emoji: '📚' }
      })
    ]
    const worktrees = [
      makeWorktree({ id: 'wt-api', repoId: 'repo-api' }),
      makeWorktree({ id: 'wt-web', repoId: 'repo-web' }),
      makeWorktree({ id: 'wt-docs', repoId: 'repo-docs' })
    ]
    const folderWorkspaces = [
      makeFolderWorkspace({ id: 'fw-home', projectGroupId: 'home-local', name: 'My Workspace' }),
      makeFolderWorkspace({ id: 'fw-misc', projectGroupId: 'group-scratch', name: 'Scratch' })
    ]

    const resolved = resolveWorkspaceDragPreviewBadges({
      pressedKey: getWorktreeHostIdentity({ id: 'wt-api' }),
      draggedCopies: [
        { id: 'wt-api' },
        { id: 'wt-web' },
        { id: 'wt-docs' },
        { id: folderWorkspaceKey('fw-home') },
        { id: folderWorkspaceKey('fw-misc') }
      ],
      worktrees,
      repos,
      folders: folderWorkspaces
    })

    expect(resolved.pressed.data.appearance.icon).toEqual({ type: 'letters', text: 'AS' })
    expect(resolved.selected.map((entry) => entry.data.appearance.icon)).toEqual([
      { type: 'letters', text: 'AS' },
      { type: 'letters', text: 'BW' },
      { type: 'emoji', emoji: '📚' },
      { type: 'lucide', name: 'House' },
      { type: 'lucide', name: 'Folder' }
    ])
    // Distinct auto colors assigned to different letter repos
    expect(resolved.selected[0]?.data.appearance.color).not.toBe(
      resolved.selected[1]?.data.appearance.color
    )
  })
})
