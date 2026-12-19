import { expect, it } from 'vitest'
import { createTestStore } from '../../../testing/app-store-test-fixture'
import { makeWorktree } from '../../worktrees/worktree.test-fixture'

const WT = 'wt-1'
const GROUP = 'group-1'

// A main-owned or paired-server tab still reads as a preview after a pin or an edit until the frame
// that ends it lands: an explorer click in between must not evict it, its file record or its draft.
function storeWithPreview(state: { isPinned?: boolean; isDirty?: boolean }) {
  const store = createTestStore()
  store.setState({
    activeWorktreeId: WT,
    repos: [{ id: 'repo-1', path: '/repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { 'repo-1': [makeWorktree({ id: WT, repoId: 'repo-1', path: '/repo' })] },
    openFiles: [
      {
        id: '/repo/a.ts',
        filePath: '/repo/a.ts',
        relativePath: 'a.ts',
        worktreeId: WT,
        language: 'typescript',
        isDirty: state.isDirty === true,
        isPreview: true,
        mode: 'edit'
      }
    ],
    editorDrafts: state.isDirty ? { '/repo/a.ts': 'unsaved' } : {},
    groupsByWorktree: {
      [WT]: [{ id: GROUP, worktreeId: WT, activeTabId: 'tab-a', tabOrder: ['tab-a'] }]
    },
    activeGroupIdByWorktree: { [WT]: GROUP },
    unifiedTabsByWorktree: {
      [WT]: [
        {
          id: 'tab-a',
          entityId: '/repo/a.ts',
          groupId: GROUP,
          worktreeId: WT,
          contentType: 'editor',
          label: 'a.ts',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0,
          isPreview: true,
          ...(state.isPinned ? { isPinned: true } : {})
        }
      ]
    }
  })
  return store
}

it.each([
  ['pinned', { isPinned: true, isDirty: false }],
  ['dirty', { isPinned: false, isDirty: true }]
] as const)(
  'keeps a %s preview file and its draft when another preview opens',
  async (_case, state) => {
    const store = storeWithPreview(state)
    await store.getState().openFile(
      {
        filePath: '/repo/b.ts',
        relativePath: 'b.ts',
        worktreeId: WT,
        language: 'typescript',
        mode: 'edit'
      },
      { preview: true, targetGroupId: GROUP }
    )
    const after = store.getState()
    expect(after.openFiles.find((file) => file.id === '/repo/a.ts')).toMatchObject({
      filePath: '/repo/a.ts',
      isDirty: state.isDirty === true
    })
    expect(after.editorDrafts['/repo/a.ts']).toBe(state.isDirty ? 'unsaved' : undefined)
  }
)

it.each([
  ['pinned', { isPinned: true, isDirty: false }],
  ['dirty', { isPinned: false, isDirty: true }]
] as const)('keeps a %s preview tab when a preview tab is created beside it', (_case, state) => {
  const store = storeWithPreview(state)
  store.getState().createUnifiedTab(WT, 'editor', {
    entityId: '/repo/b.ts',
    label: 'b.ts',
    isPreview: true,
    targetGroupId: GROUP
  })
  expect(store.getState().unifiedTabsByWorktree[WT]!.map((tab) => tab.id)).toContain('tab-a')
})
