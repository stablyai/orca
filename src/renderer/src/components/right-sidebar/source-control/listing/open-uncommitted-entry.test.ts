import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { joinPath } from '@/lib/path'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { openUncommittedEntry } from './open-uncommitted-entry'

const root = '/repo'
const worktreeId = 'repo::/repo'
const state = useAppStore.getState

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    worktreesByRepo: {
      repo: [makeWorktree({ id: worktreeId, repoId: 'repo', path: root, hostId: 'local' })]
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function openMarkdown(relativePath: string, preview: boolean): string {
  return state().openFile(
    {
      filePath: joinPath(root, relativePath),
      relativePath,
      worktreeId,
      language: 'markdown',
      mode: 'edit'
    },
    { preview }
  )
}

it('keeps a deferred permanent open and its unsaved draft when another preview opens', async () => {
  const composed = '메모.md'
  const listed = composed.normalize('NFD')
  const lookup = Promise.withResolvers<{ listedUnicodePath: string }>()
  vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
  vi.stubGlobal('window', { api: { fs: { stat: () => lookup.promise } } })

  const fileId = openMarkdown(listed, true)
  const tabOf = () =>
    state().unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.entityId === fileId)
  expect(tabOf()?.isPreview).toBe(true)

  const keeping = openUncommittedEntry(
    state,
    worktreeId,
    root,
    {
      path: composed,
      status: 'untracked',
      area: 'unstaged'
    },
    { preview: false }
  )
  const otherId = openMarkdown('other.md', false)
  lookup.resolve({ listedUnicodePath: listed })
  await keeping

  expect(state().activeFileId).toBe(otherId)
  expect(tabOf()?.isPreview).toBeFalsy()
  state().setEditorDraft(fileId, '# Unsaved notes')
  state().markFileDirty(fileId, true)
  const nextId = openMarkdown('next.md', true)

  expect(state().activeFileId).toBe(nextId)
  expect(tabOf()?.entityId).toBe(fileId)
  expect(state().editorDrafts[fileId]).toBe('# Unsaved notes')
})

it('keeps an empty unsaved draft before its dirty flag updates', () => {
  const fileId = openMarkdown('first.md', true)
  state().setEditorDraft(fileId, '')
  openMarkdown('next.md', true)

  expect(state().unifiedTabsByWorktree[worktreeId]?.some((tab) => tab.entityId === fileId)).toBe(
    true
  )
  expect(state().editorDrafts[fileId]).toBe('')
})
