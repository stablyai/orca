import { describe, expect, it } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../../../shared/repository/appearance/repo-badge-color'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  resolveDragPreviewLabel,
  resolveWorkspaceDragPreviewBadges,
  selectDragPreviewEntries,
  type SidebarDragPreviewEntry,
  type SidebarDragPreviewLabelSpec
} from './sidebar-drag-preview-model'

const botEntry = (id: string): SidebarDragPreviewEntry<string> => ({ id, kind: 'bot', data: id })
const groupEntry = (id: string): SidebarDragPreviewEntry<string> => ({
  id,
  kind: 'group',
  data: id
})
const workspaceEntry = (id: string, projectKey: string): SidebarDragPreviewEntry<string> => ({
  id,
  kind: 'workspace',
  projectKey,
  data: id
})

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'displayName'>): Repo {
  return {
    path: `/repos/${overrides.id}`,
    badgeColor: DEFAULT_REPO_BADGE_COLOR,
    addedAt: 1,
    ...overrides
  }
}

describe('selectDragPreviewEntries', () => {
  it('leads with pressed, deduplicates ids, and caps bot faces at 3 (including single-item drags)', () => {
    const solo = botEntry('bot-1')
    expect(selectDragPreviewEntries(solo, [solo])).toEqual([solo])

    const pressed = botEntry('bot-3')
    const selected = ['bot-1', 'bot-2', 'bot-3', 'bot-4', 'bot-5'].map(botEntry)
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

  it('prioritizes distinct projects before repeating badges from the same repo', () => {
    const distinctSelected = [
      workspaceEntry('wt-a1', 'repo-a'),
      workspaceEntry('wt-a2', 'repo-a'),
      workspaceEntry('wt-a3', 'repo-a'),
      workspaceEntry('wt-b1', 'repo-b'),
      workspaceEntry('wt-c1', 'repo-c')
    ]
    expect(
      selectDragPreviewEntries(distinctSelected[0], distinctSelected).map((entry) => ({
        id: entry.id,
        projectKey: entry.projectKey
      }))
    ).toEqual([
      { id: 'wt-a1', projectKey: 'repo-a' },
      { id: 'wt-b1', projectKey: 'repo-b' },
      { id: 'wt-c1', projectKey: 'repo-c' }
    ])

    const sameRepoSelected = ['wt-1', 'wt-2', 'wt-3', 'wt-4', 'wt-5'].map((id) =>
      workspaceEntry(id, 'repo-a')
    )
    expect(
      selectDragPreviewEntries(sameRepoSelected[0], sameRepoSelected).map((entry) => entry.id)
    ).toEqual(['wt-1', 'wt-2', 'wt-3'])
  })
})

describe('resolveDragPreviewLabel', () => {
  it('resolves single titles, homogeneous typed counts, and mixed item counts', () => {
    const cases: readonly [
      readonly Pick<SidebarDragPreviewEntry, 'kind'>[],
      number,
      string,
      SidebarDragPreviewLabelSpec
    ][] = [
      [[botEntry('bot-1')], 1, 'Release Notes', { kind: 'single', title: 'Release Notes' }],
      [
        [botEntry('b1'), botEntry('b2')],
        5,
        'Release Notes',
        { kind: 'count', noun: 'bot', count: 5 }
      ],
      [
        [groupEntry('g1'), groupEntry('g2')],
        2,
        'Ops Standup',
        { kind: 'count', noun: 'group', count: 2 }
      ],
      [
        [workspaceEntry('w1', 'r1'), workspaceEntry('w2', 'r2')],
        5,
        'main',
        { kind: 'count', noun: 'workspace', count: 5 }
      ],
      [
        [botEntry('b1'), groupEntry('g1'), botEntry('b2')],
        3,
        'Release Notes',
        { kind: 'count', noun: 'item', count: 3 }
      ]
    ]

    for (const [entries, totalCount, singleTitle, expected] of cases) {
      expect(resolveDragPreviewLabel({ entries, totalCount, singleTitle })).toEqual(expected)
    }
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
    const folders = [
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
      folders
    })

    expect(resolved.pressed.data.icon).toEqual({ type: 'letters', text: 'AS' })
    expect(resolved.selected.map((entry) => entry.data.icon)).toEqual([
      { type: 'letters', text: 'AS' },
      { type: 'letters', text: 'BW' },
      { type: 'emoji', emoji: '📚' },
      { type: 'lucide', name: 'House' },
      { type: 'lucide', name: 'Folder' }
    ])
    expect(resolved.selected[0]?.data.color).not.toBe(resolved.selected[1]?.data.color)
  })
})
