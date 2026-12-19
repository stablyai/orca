// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import type {
  GitBranchChangeEntry,
  GitDiffResult
} from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { getCombinedDiffFileTreeSectionKey } from '../resolve-changes/combined-diff-section-identity'
import { useCombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import { useCombinedDiffSectionLoadRegistry } from './combined-diff-section-load-registry'
import { useCombinedDiffSectionLoader } from './use-combined-diff-section-loader'
import { useCombinedDiffSectionRetry } from './use-combined-diff-section-retry'
import { useCombinedDiffSectionRevalidation } from './use-combined-diff-section-revalidation'

const emptyViewSeed = { scrollTop: 0, scrollAnchor: null, unsavedEntries: [] }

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
const unstaged: GitStatusEntry = { ...staged, area: 'unstaged' }
const unstagedFile = makeOpenFile({
  id: 'unstaged-review',
  filePath: '/repo',
  relativePath: '',
  worktreeId: 'review-worktree',
  mode: 'diff',
  diffSource: 'combined-uncommitted',
  combinedAreaFilter: 'unstaged',
  uncommittedEntriesSnapshot: [unstaged]
})
const branchEntry: GitBranchChangeEntry = { path: 'branch.txt', status: 'modified' }
const stagedFile = makeOpenFile({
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
    useAppStore
      .getState()
      .setGitStatus(stagedFile.worktreeId, { entries, conflictOperation: 'unknown' })
  )
}

function initialSection(
  mode: 'all' | 'uncommitted',
  entry: GitStatusEntry | GitBranchChangeEntry
): DiffSection {
  return {
    path: entry.path,
    status: entry.status,
    area: 'area' in entry ? entry.area : undefined,
    key: getCombinedDiffFileTreeSectionKey(mode, entry),
    // Branch rows stay collapsed so only the reviewed uncommitted row loads.
    collapsed: !('area' in entry),
    loading: 'area' in entry,
    dirty: false,
    diffResult: null,
    originalContent: '',
    modifiedContent: '',
    largeDiffRenderLimit: null
  }
}

async function openReview(
  read: (args: { staged: boolean }) => Promise<GitDiffResult>,
  {
    file = stagedFile,
    status = [staged],
    awaitFirstBody = true
  }: { file?: OpenFile; status?: GitStatusEntry[]; awaitFirstBody?: boolean } = {}
) {
  vi.stubGlobal('api', { git: { diff: read } })
  publishStatus(status)
  const mode = file.diffSource === 'combined-all' ? 'all' : 'uncommitted'
  const initialEntries = [
    ...(file.uncommittedEntriesSnapshot ?? []),
    ...(file.branchEntriesSnapshot ?? [])
  ]
  const { result } = renderHook(() => {
    const [sections, setSections] = useState<DiffSection[]>(() =>
      initialEntries.map((entry) => initialSection(mode, entry))
    )
    const [, setSectionHeights] = useState<Record<number, number>>({})
    const gitStatusEntries = useAppStore((state) => state.gitStatusByWorktree[file.worktreeId])
    const registry = useCombinedDiffSectionLoadRegistry(sections)
    const entrySet = useCombinedDiffEntrySet({
      file,
      gitStatusEntries,
      liveBranchEntries: [],
      sectionsRef: registry.sectionsRef,
      viewSeed: emptyViewSeed,
      // The harness builds its sections up front, so there is no seed left to consume.
      viewSeedConsumed: true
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
      hasUncommittedEntriesSnapshot: entrySet.hasUncommittedEntriesSnapshot,
      registry,
      requestSectionReload,
      sectionIndexByKeyRef: {
        current: new Map(
          entrySet.entries.map((entry, index) => [
            getCombinedDiffFileTreeSectionKey(mode, entry),
            index
          ])
        )
      },
      sectionEntries: entrySet.entries,
      shouldAutoReloadFromGitStatus: entrySet.shouldAutoReloadFromGitStatus,
      treeMode: entrySet.treeMode
    })
    return {
      section: sections[0],
      setCollapsed(collapsed: boolean) {
        setSections(([section, ...rest]) => [{ ...section, collapsed }, ...rest])
        if (!collapsed) {
          registry.loadSchedulerRef.current.request(0)
        }
      }
    }
  })
  await act(async () => {})
  if (awaitFirstBody) {
    expect(result.current.section.modifiedContent, result.current.section.error).toBe(
      'base\nfirst staged hunk\n'
    )
  }
  return result
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('refreshes the saved body when a restaged section expands while the path is still staged', async () => {
  let liveDiff = textDiff(before, saved)
  const review = await openReview(async () => liveDiff)
  act(() => review.current.setCollapsed(true))
  liveDiff = textDiff(before, updated)
  publishStatus([restaged])
  await act(async () => review.current.setCollapsed(false))
  expect(review.current.section.modifiedContent).toBe(
    'base\nfirst staged hunk\nsecond staged hunk\n'
  )
})

it('shows the newest body when a collapsed section is restaged twice before expanding', async () => {
  let liveDiff = textDiff(before, saved)
  const review = await openReview(async () => liveDiff)
  act(() => review.current.setCollapsed(true))
  publishStatus([restaged])
  liveDiff = textDiff(before, updated)
  publishStatus([{ ...staged, indexOid: 'second-restage-index' }])
  await act(async () => review.current.setCollapsed(false))
  expect(review.current.section.modifiedContent).toBe(
    'base\nfirst staged hunk\nsecond staged hunk\n'
  )
})

it('keeps the saved body when a commit lands while the restage refresh is in flight', async () => {
  const refresh = Promise.withResolvers<GitDiffResult>()
  const refreshStarted = Promise.withResolvers<void>()
  let read = async () => textDiff(before, saved)
  const review = await openReview(() => read())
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

it('refreshes a loaded unstaged section when a partial stage rewrites the index', async () => {
  let liveDiff = textDiff(before, saved)
  const read = vi.fn(async () => liveDiff)
  const review = await openReview(read, { file: unstagedFile, status: [unstaged] })
  act(() => review.current.setCollapsed(true))
  publishStatus([unstaged, { ...staged, path: 'other.txt' }])
  await act(async () => review.current.setCollapsed(false))
  expect(read).toHaveBeenCalledTimes(1)

  act(() => review.current.setCollapsed(true))
  liveDiff = textDiff(before, updated)
  // `git add -p` stages one hunk: both rows of the path now point at the new index blob.
  publishStatus([
    { ...staged, indexOid: 'partially-staged-index' },
    { ...unstaged, indexOid: 'partially-staged-index' }
  ])
  await act(async () => review.current.setCollapsed(false))
  expect(review.current.section.modifiedContent).toBe(
    'base\nfirst staged hunk\nsecond staged hunk\n'
  )
})

it('keeps the saved body when a deferred restage refresh mounts after the commit', async () => {
  let liveDiff = textDiff(before, saved)
  const read = vi.fn(async () => liveDiff)
  const review = await openReview(read)
  act(() => review.current.setCollapsed(true))
  publishStatus([restaged])
  liveDiff = textDiff(updated, updated)
  publishStatus([])
  await act(async () => review.current.setCollapsed(false))
  // The commit retired the pin before the deferred reload ran, so it skips the read.
  expect(read).toHaveBeenCalledTimes(1)
  expect(review.current.section.modifiedContent).toBe('base\nfirst staged hunk\n')
})

it('refreshes a restaged section in the All Changes tab', async () => {
  let liveDiff = textDiff(before, saved)
  const file = makeOpenFile({
    ...stagedFile,
    diffSource: 'combined-all',
    combinedAreaFilter: undefined,
    branchCompare: {
      baseRef: 'origin/main',
      compareRef: 'HEAD',
      baseOid: 'base-oid',
      headOid: 'head-oid',
      mergeBase: 'merge-base-oid',
      compareVersion: 'v1'
    },
    branchEntriesSnapshot: [branchEntry]
  })
  const review = await openReview(async () => liveDiff, { file })
  act(() => review.current.setCollapsed(true))
  liveDiff = textDiff(before, updated)
  publishStatus([restaged])
  await act(async () => review.current.setCollapsed(false))
  expect(review.current.section.modifiedContent).toBe(
    'base\nfirst staged hunk\nsecond staged hunk\n'
  )
})

it('keeps the unstaged body when the reviewed file is fully staged', async () => {
  let fullyStaged = false
  // After a full stage the index matches the file: HEAD-vs-index keeps the hunk, index-vs-file is empty.
  const read = vi.fn(async ({ staged: readsIndex }: { staged: boolean }) =>
    fullyStaged && !readsIndex ? textDiff(saved, saved) : textDiff(before, saved)
  )
  const review = await openReview(read, { file: unstagedFile, status: [unstaged] })
  act(() => review.current.setCollapsed(true))
  fullyStaged = true
  publishStatus([{ ...staged, indexOid: 'fully-staged-index' }])
  await act(async () => review.current.setCollapsed(false))
  expect(read).toHaveBeenCalledTimes(2)
  expect(review.current.section.originalContent).toBe('base\n')
  expect(review.current.section.modifiedContent).toBe('base\nfirst staged hunk\n')
})

it('applies the fresh unstaged body when a partial stage is then committed', async () => {
  let liveDiff = textDiff(before, saved)
  const review = await openReview(async () => liveDiff, {
    file: unstagedFile,
    status: [unstaged]
  })
  act(() => review.current.setCollapsed(true))
  publishStatus([
    { ...staged, indexOid: 'partially-staged-index' },
    { ...unstaged, indexOid: 'partially-staged-index' }
  ])
  liveDiff = textDiff(saved, updated)
  // Committing keeps the index blob, so the unstaged row still carries the pin.
  publishStatus([{ ...unstaged, indexOid: 'partially-staged-index' }])
  await act(async () => review.current.setCollapsed(false))
  expect(review.current.section.originalContent).toBe('base\nfirst staged hunk\n')
  expect(review.current.section.modifiedContent).toBe(
    'base\nfirst staged hunk\nsecond staged hunk\n'
  )
})

it('keeps the first body when a restage during the first load is then committed', async () => {
  const firstLoad = Promise.withResolvers<GitDiffResult>()
  const read = vi
    .fn<() => Promise<GitDiffResult>>()
    .mockReturnValueOnce(firstLoad.promise)
    .mockResolvedValue(textDiff(updated, updated))
  const review = await openReview(read, { awaitFirstBody: false })
  publishStatus([restaged])
  await act(async () => firstLoad.resolve(textDiff(before, saved)))
  publishStatus([])
  await act(async () => review.current.setCollapsed(false))
  expect(read).toHaveBeenCalledTimes(1)
  expect(review.current.section.modifiedContent).toBe('base\nfirst staged hunk\n')
})
