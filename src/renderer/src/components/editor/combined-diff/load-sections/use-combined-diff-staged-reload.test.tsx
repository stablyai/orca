// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import type { GitDiffResult } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { useCombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import { useCombinedDiffSectionLoadRegistry } from './combined-diff-section-load-registry'
import { useCombinedDiffSectionLoader } from './use-combined-diff-section-loader'
import { useCombinedDiffSectionRetry } from './use-combined-diff-section-retry'
import { useCombinedDiffSectionRevalidation } from './use-combined-diff-section-revalidation'

vi.mock('./combined-diff-section-connection', () => ({
  acquireCombinedDiffSectionOperation: () => ({
    context: { target: { kind: 'local' }, worktreePath: '/repo' },
    assertCurrent: () => {}
  })
}))

const staged: GitStatusEntry = {
  path: 'review.txt',
  status: 'modified',
  area: 'staged',
  indexOid: 'original-index'
}
const restaged = { ...staged, indexOid: 'updated-index' }
const file = makeOpenFile({
  id: 'staged-review',
  filePath: '/repo',
  relativePath: '',
  worktreeId: 'review-worktree',
  mode: 'diff',
  diffSource: 'combined-uncommitted',
  combinedAreaFilter: 'staged',
  uncommittedEntriesSnapshot: [staged]
})
const before = 'base\n'
const saved = 'base\nfirst staged hunk\n'
const updated = 'base\nfirst staged hunk\nsecond staged hunk\n'

function textDiff(originalContent: string, modifiedContent: string): GitDiffResult {
  return {
    kind: 'text',
    originalContent,
    modifiedContent,
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}

function publishStatus(entries: GitStatusEntry[]): void {
  act(() =>
    useAppStore.getState().setGitStatus(file.worktreeId, { entries, conflictOperation: 'unknown' })
  )
}

async function openStagedReview(read: () => Promise<GitDiffResult>) {
  vi.stubGlobal('api', { git: { diff: read } })
  publishStatus([staged])
  const { result } = renderHook(() => {
    const [sections, setSections] = useState<DiffSection[]>([
      {
        ...staged,
        key: 'staged-review.txt',
        collapsed: false,
        loading: true,
        dirty: false,
        diffResult: null,
        originalContent: '',
        modifiedContent: '',
        largeDiffRenderLimit: null
      }
    ])
    const [, setSectionHeights] = useState<Record<number, number>>({})
    const gitStatusEntries = useAppStore((state) => state.gitStatusByWorktree[file.worktreeId])
    const registry = useCombinedDiffSectionLoadRegistry(sections)
    const entrySet = useCombinedDiffEntrySet({
      file,
      gitStatusEntries,
      liveBranchEntries: [],
      sectionsRef: registry.sectionsRef
    })
    useCombinedDiffSectionLoader({
      entrySet,
      file,
      isVisible: true,
      generation: 0,
      registry,
      sectionCount: sections.length,
      setSectionHeights,
      setSections
    })
    const { requestSectionReload } = useCombinedDiffSectionRetry({
      invalidateViewStateCache: () => {},
      registry,
      setSectionHeights,
      setSections
    })
    useCombinedDiffSectionRevalidation({
      file,
      gitStatusEntries,
      registry,
      requestSectionReload,
      sectionIndexByKeyRef: { current: new Map() },
      sectionEntries: entrySet.entries,
      shouldAutoReloadFromGitStatus: entrySet.shouldAutoReloadFromGitStatus,
      treeMode: entrySet.treeMode
    })
    return {
      section: sections[0],
      setCollapsed(collapsed: boolean) {
        setSections(([section]) => [{ ...section, collapsed }])
        if (!collapsed) {
          registry.loadSchedulerRef.current.request(0)
        }
      }
    }
  })
  await act(async () => {})
  expect(result.current.section.modifiedContent, result.current.section.error).toBe(
    'base\nfirst staged hunk\n'
  )
  return result
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('refreshes the saved body when a restaged section expands while the path is still staged', async () => {
  let liveDiff = textDiff(before, saved)
  const review = await openStagedReview(async () => liveDiff)
  act(() => review.current.setCollapsed(true))
  liveDiff = textDiff(before, updated)
  publishStatus([restaged])
  await act(async () => review.current.setCollapsed(false))
  expect(review.current.section.modifiedContent).toBe(
    'base\nfirst staged hunk\nsecond staged hunk\n'
  )
})

it('keeps the saved body when a collapsed section loses its staged source before expansion', async () => {
  let liveDiff = textDiff(before, saved)
  const review = await openStagedReview(async () => liveDiff)
  act(() => review.current.setCollapsed(true))
  publishStatus([restaged])
  liveDiff = textDiff(updated, updated)
  publishStatus([{ ...staged, path: 'other.txt' }])
  await act(async () => review.current.setCollapsed(false))
  expect(review.current.section.originalContent).toBe('base\n')
  expect(review.current.section.modifiedContent).toBe('base\nfirst staged hunk\n')
})

it('keeps the saved body when a refresh is already running and its staged source disappears', async () => {
  const refresh = Promise.withResolvers<GitDiffResult>()
  const refreshStarted = Promise.withResolvers<void>()
  let read = async () => textDiff(before, saved)
  const review = await openStagedReview(() => read())
  act(() => review.current.setCollapsed(true))
  read = () => {
    refreshStarted.resolve()
    return refresh.promise
  }
  publishStatus([restaged])
  await act(async () => review.current.setCollapsed(false))
  await refreshStarted.promise
  publishStatus([])
  await act(async () => refresh.resolve(textDiff(updated, updated)))
  expect(review.current.section.originalContent).toBe('base\n')
  expect(review.current.section.modifiedContent).toBe('base\nfirst staged hunk\n')
})
