import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { createFileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'
import { openMatchResult } from './search-match-open'

const initial = useAppStore.getState()

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

it('switches an already-open rich Markdown tab to source so the match line can be revealed', () => {
  vi.stubGlobal('requestAnimationFrame', () => 1)
  const store = useAppStore.getState()
  const fileId = store.openFile({
    filePath: '/repo/README.md',
    relativePath: 'README.md',
    worktreeId: 'wt-search-open',
    runtimeEnvironmentId: null,
    language: 'markdown',
    mode: 'edit'
  })
  if (typeof fileId !== 'string') {
    throw new Error('Expected synchronous open')
  }
  store.setMarkdownViewMode(fileId, 'rich')

  openMatchResult({
    resultOwner: createFileSearchResultOwner('wt-search-open', null, {
      rootPath: '/repo',
      executionHostId: 'local'
    }),
    fileResult: { filePath: '/repo/README.md', relativePath: 'README.md', matches: [] },
    match: { line: 40, column: 3, matchLength: 6, lineContent: '  needle here' },
    openFile: store.openFile,
    setMarkdownViewMode: store.setMarkdownViewMode,
    setPendingEditorReveal: store.setPendingEditorReveal,
    revealRafRef: { current: null },
    revealInnerRafRef: { current: null }
  })

  expect(useAppStore.getState().markdownViewMode[fileId]).toBe('source')
})
