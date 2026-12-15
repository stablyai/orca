// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { useAppStore } from '@/store'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import type { GitStatusEntry } from '../../../../../shared/git/status/git-status-types'
import type { DiffContent, OutstandingDiffRead } from './editor-panel-content-types'
import { useEditorPanelActiveTabContentLoad } from './useEditorPanelActiveTabContentLoad'
import { useEditorPanelDiffContentLoader } from './useEditorPanelDiffContentLoader'

vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', () => ({
  getEditorFileReadContext: () => ({ target: { kind: 'local' } })
}))

const previousSettings = useAppStore.getState().settings

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState({ settings: previousSettings })
})

it.each([10, 100])('shares one encoding read across %i status publications', async (updates) => {
  useAppStore.setState({ settings: createGlobalSettingsFixture({ diffFileEncoding: 'gbk' }) })
  const file = makeOpenFile({
    id: 'diff-tab',
    filePath: '/repo/short.c',
    relativePath: 'short.c',
    worktreeId: 'wt',
    mode: 'diff',
    diffSource: 'unstaged'
  })
  const cached: DiffContent = {
    kind: 'text',
    originalContent: '// before',
    modifiedContent: '// after',
    originalIsBinary: false,
    modifiedIsBinary: false
  }
  const first = Promise.withResolvers<DiffContent>()
  const second = Promise.withResolvers<DiffContent>()
  const read = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  vi.stubGlobal('api', { git: { diff: read } })
  const diffReadGenerationCounterRef = { current: 0 }
  const diffReadGenerationRef = { current: {} }
  const outstandingDiffReadsRef: { current: Record<string, OutstandingDiffRead> } = { current: {} }
  const loadFileContent = vi.fn()
  const { rerender, result } = renderHook(
    ({ status }: { status: GitStatusEntry[] }) => {
      const [diffContents, setDiffContents] = useState<Record<string, DiffContent>>({
        [file.id]: cached
      })
      const loadDiffContent = useEditorPanelDiffContentLoader({
        diffReadGenerationCounterRef,
        diffReadGenerationRef,
        outstandingDiffReadsRef,
        setDiffContents
      })
      useEditorPanelActiveTabContentLoad({
        activeFile: file,
        selectedConflictReviewFile: null,
        isVisible: true,
        isChangesMode: false,
        gitStatusEntries: status,
        fileContents: {},
        diffContents,
        fileReadGenerationRef: { current: {} },
        outstandingFileReadsRef: { current: {} },
        diffReadGenerationRef,
        outstandingDiffReadsRef,
        loadFileContent,
        loadDiffContent
      })
      return diffContents[file.id]
    },
    { initialProps: { status: [] } }
  )
  for (let index = 0; index < updates; index++) {
    rerender({ status: [] })
  }
  expect(read).toHaveBeenCalledTimes(1)
  act(() =>
    useAppStore.setState({ settings: createGlobalSettingsFixture({ diffFileEncoding: 'gb18030' }) })
  )
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => {
    second.resolve({ ...cached, modifiedContent: '// latest' })
    first.resolve({ ...cached, modifiedContent: '// stale' })
  })
  expect(result.current.modifiedContent).toBe('// latest')
  expect(read).toHaveBeenCalledTimes(2)

  const obsolete = Promise.withResolvers<DiffContent>()
  read.mockReturnValueOnce(obsolete.promise)
  act(() =>
    useAppStore.setState({ settings: createGlobalSettingsFixture({ diffFileEncoding: 'gbk' }) })
  )
  act(() =>
    useAppStore.setState({ settings: createGlobalSettingsFixture({ diffFileEncoding: 'gb18030' }) })
  )
  await act(async () => {
    obsolete.resolve({ ...cached, modifiedContent: '// stale after changing settings back' })
  })
  expect(result.current.modifiedContent).toBe('// latest')
  expect(read).toHaveBeenCalledTimes(3)
})
