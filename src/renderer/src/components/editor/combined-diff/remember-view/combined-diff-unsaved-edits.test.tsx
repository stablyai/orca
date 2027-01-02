// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { reloadOtherViewsAfterSave } from '../../external-changes/reload-from-disk/editor-reload-tab-state'
import { useCombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import { useCombinedDiffSectionLoader } from '../load-sections/use-combined-diff-section-loader'
import { useCombinedDiffSectionRevalidation } from '../load-sections/use-combined-diff-section-revalidation'
import { useCombinedDiffSectionRetry } from '../load-sections/use-combined-diff-section-retry'
import { useCombinedDiffStaleBaselineRefresh } from '../load-sections/use-combined-diff-stale-baseline-refresh'
import { createCombinedDiffSectionIndexMap } from '../resolve-changes/combined-diff-section-identity'
import { useCombinedDiffSectionRowKeys } from '../resolve-changes/use-combined-diff-section-row-keys'
import { useCombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import {
  clearCombinedDiffViewMemory,
  type CombinedDiffViewSuccession
} from './combined-diff-view-cache'
import { readCombinedDiffViewSeed } from './combined-diff-view-seed'
import { useCombinedDiffViewPersist } from './use-combined-diff-view-persist'
import { useCombinedDiffViewRestore } from './use-combined-diff-view-restore'

type DiffMount = (editor: object, monacoApi: unknown) => void
const sectionBody = vi.hoisted((): { onMount: DiffMount | null } => ({ onMount: null }))

// The body hosts Monaco's DiffEditor; keep its onMount to hand the section real Monaco models.
vi.mock('../../diff/sections/DiffSectionBody', () => ({
  DiffSectionBody: (props: { onMount: DiffMount }) => {
    sectionBody.onMount = props.onMount
    return null
  }
}))

vi.mock('../load-sections/combined-diff-section-connection', () => ({
  acquireCombinedDiffSectionOperation: () => ({
    context: {
      target: { kind: 'local' },
      expectedExecutionHostId: 'local',
      worktreePath: '/repo'
    },
    assertCurrent: () => {}
  })
}))

const edited: GitStatusEntry = {
  path: 'edited.ts',
  status: 'modified',
  area: 'unstaged',
  added: 1,
  removed: 1
}
const other: GitStatusEntry = { ...edited, path: 'other.ts' }
const reviewFile = makeOpenFile({
  id: 'all-changes',
  filePath: '/repo',
  relativePath: 'All Changes',
  worktreeId: 'worktree',
  mode: 'diff',
  diffSource: 'combined-uncommitted',
  uncommittedEntriesSnapshot: [edited, other]
})

const changesFile = {
  ...reviewFile,
  combinedAreaFilter: 'unstaged',
  sourceControlOwnerHostId: 'local' as const
}
const created: GitStatusEntry = {
  path: 'new.ts',
  status: 'untracked',
  area: 'untracked',
  added: 1,
  removed: 0
}

function publishStatus(entries: GitStatusEntry[]): void {
  useAppStore
    .getState()
    .setGitStatus(reviewFile.worktreeId, { entries, conflictOperation: 'unknown' }, 'local')
}

async function openReview(file = reviewFile, renderedIndices = [0, 1], otherText = 'on disk\n') {
  const succession: CombinedDiffViewSuccession = {
    contentKey: 'uncommitted',
    scopeId: file.id,
    isScopeOpen: () => false
  }
  const view = renderHook(() => {
    const [sections, setSections] = useState<DiffSection[]>([])
    const [sectionHeights, setSectionHeights] = useState<Record<number, number>>({})
    const [generation, setGeneration] = useState(0)
    const gitStatusEntries = useAppStore((state) => state.gitStatusByWorktree[file.worktreeId])
    const [viewSeed] = useState(() =>
      readCombinedDiffViewSeed(
        file.id,
        file.worktreeId,
        succession,
        file.uncommittedEntriesSnapshot
      )
    )
    const [viewSeedConsumed, setViewSeedConsumed] = useState(viewSeed.unsavedEntries.length === 0)
    const markViewSeedConsumed = useCallback(() => setViewSeedConsumed(true), [])
    const registry = useCombinedDiffSectionLoadRegistry(sections)
    const [shownSnapshot, setShownSnapshot] = useState(file.uncommittedEntriesSnapshot)
    const entrySet = useCombinedDiffEntrySet({
      file,
      gitStatusEntries,
      liveBranchEntries: [],
      sectionsRef: registry.sectionsRef,
      shownSnapshot,
      viewSeed,
      viewSeedConsumed
    })
    const { invalidateViewStateCache, memoryLeaseRef } = useCombinedDiffViewRestore({
      entrySet,
      file,
      gitStatusEntries,
      registry,
      setGeneration,
      setSectionHeights,
      setSections,
      succession,
      viewSeed,
      onSnapshotShown: setShownSnapshot,
      onViewSeedConsumed: markViewSeedConsumed,
      viewStateKey: file.id
    })
    const { loadSection } = useCombinedDiffSectionLoader({
      entrySet,
      file,
      isVisible: true,
      generation,
      registry,
      sectionCount: sections.length,
      setSectionHeights,
      setSections
    })
    // No virtualizer here: by default only the files the tab was opened with are on screen.
    registry.renderedIndicesRef.current = new Set(renderedIndices)
    const { baselineReloads } = useCombinedDiffSectionRowKeys({ generation, sections })
    useCombinedDiffStaleBaselineRefresh({ baselineReloads, registry })
    const { requestSectionReload } = useCombinedDiffSectionRetry({
      invalidateViewStateCache,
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
      sectionIndexByKeyRef: { current: createCombinedDiffSectionIndexMap(sections) },
      sectionEntries: entrySet.entries,
      setSections,
      shouldAutoReloadFromGitStatus: entrySet.shouldAutoReloadFromGitStatus,
      treeMode: entrySet.treeMode
    })
    useCombinedDiffViewPersist({
      combinedGitStatusSignature: '',
      entryCount: entrySet.entries.length,
      entrySignature: entrySet.entrySignature,
      listSnapshot: file.uncommittedEntriesSnapshot,
      loadedIndicesRef: registry.loadedIndicesRef,
      memoryLeaseRef,
      scrollContainerRef: { current: null },
      sectionHeights,
      sections,
      viewStateKey: file.id
    })
    return { generation, sections, setSections, loadSection, requestSectionReload }
  })
  await waitFor(() =>
    expect(view.result.current.sections.slice(0, 2)).toMatchObject([
      { path: edited.path, loading: false },
      { path: other.path, modifiedContent: otherText }
    ])
  )
  return view
}

type ReviewResult = Awaited<ReturnType<typeof openReview>>['result']

/** What typing in a section's editor records. */
function typeInEditedSection({ current }: ReviewResult): void {
  act(() =>
    current.setSections((sections) =>
      sections.map((section) =>
        section.path === edited.path
          ? { ...section, modifiedContent: 'typed, not saved\n', dirty: true }
          : section
      )
    )
  )
}

function undoEditedSection({ current }: ReviewResult): void {
  act(() =>
    current.setSections((sections) =>
      sections.map((section) =>
        section.path === edited.path
          ? { ...section, modifiedContent: 'on disk\n', dirty: false }
          : section
      )
    )
  )
}

const savedDiff = {
  kind: 'text',
  originalContent: 'base\n',
  modifiedContent: 'on disk\n',
  originalIsBinary: false,
  modifiedIsBinary: false
}
const draft = { path: edited.path, modifiedContent: 'typed, not saved\n', dirty: true }

beforeEach(() => {
  vi.stubGlobal('api', { git: { diff: async () => savedDiff } })
  publishStatus([edited, other])
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  clearCombinedDiffViewMemory()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
  monaco.editor.getModels().forEach((model) => model.dispose())
})

it('keeps unsaved edits when the edited file itself is staged', async () => {
  const { result } = await openReview()
  typeInEditedSection(result)
  await act(async () => publishStatus([{ ...edited, area: 'staged' }, other]))
  expect(result.current.sections).toMatchObject([
    { ...draft, area: 'unstaged' },
    { path: other.path }
  ])
})

/** Stages the edited file under its draft, then undoes the draft; the staged copy is now the old side. */
async function stageThenUndoEdit(diff: () => Promise<unknown>) {
  const view = await openReview()
  typeInEditedSection(view.result)
  await act(async () => publishStatus([{ ...edited, area: 'staged' }, other]))
  // What Git status revalidation asks for the path it saw change.
  act(() => view.result.current.requestSectionReload(0))
  const gitDiff = vi.fn(diff)
  vi.stubGlobal('api', { git: { diff: gitDiff } })
  undoEditedSection(view.result)
  return { ...view, gitDiff }
}

it('keeps a stale old side marked, without reloading again, when typing resumes mid-reload', async () => {
  let settle!: () => void
  const { result, gitDiff } = await stageThenUndoEdit(
    () =>
      new Promise((resolve) => {
        settle = () => resolve({ ...savedDiff, originalContent: 'on disk\n' })
      })
  )
  await waitFor(() => expect(gitDiff).toHaveBeenCalledTimes(1))
  typeInEditedSection(result)
  await act(async () => settle())
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))

  expect(gitDiff).toHaveBeenCalledTimes(1)
  expect(result.current.sections[0]).toMatchObject({
    ...draft,
    originalContent: 'base\n',
    baselineStale: true
  })
})

// Data loss: more typing on top of the older text could then overwrite the saved one.
it('keeps text that was saved while an older read of the file was still running', async () => {
  const { result } = await openReview()
  let settle!: () => void
  const gitDiff = vi
    .fn(async () => ({ ...savedDiff, modifiedContent: 'typed, saved\n' }))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = () => resolve({ ...savedDiff, modifiedContent: 'older\n' })
        })
    )
  vi.stubGlobal('api', { git: { diff: gitDiff } })
  act(() => result.current.requestSectionReload(0))
  await waitFor(() => expect(gitDiff).toHaveBeenCalledTimes(1))
  typeInEditedSection(result)
  act(() =>
    result.current.setSections((sections) =>
      sections.map((section) =>
        section.path === edited.path && section.diffResult?.kind === 'text'
          ? {
              ...section,
              modifiedContent: 'typed, saved\n',
              diffResult: { ...section.diffResult, modifiedContent: 'typed, saved\n' },
              dirty: false
            }
          : section
      )
    )
  )
  await act(async () => settle())

  expect(result.current.sections[0]).toMatchObject({ modifiedContent: 'typed, saved\n' })
  await waitFor(() => expect(gitDiff).toHaveBeenCalledTimes(2))
})

it('does not reload a file whose save conflict is still open', async () => {
  const { result } = await openReview()
  act(() =>
    result.current.setSections((sections) =>
      sections.map((section) =>
        section.path === edited.path ? { ...section, saveConflict: true } : section
      )
    )
  )
  vi.stubGlobal('api', {
    git: { diff: async () => ({ ...savedDiff, modifiedContent: 'newer on disk\n' }) }
  })
  await act(async () => publishStatus([edited, { ...other, area: 'staged' }]))
  await waitFor(() =>
    expect(result.current.sections[1]).toMatchObject({ modifiedContent: 'newer on disk\n' })
  )
  expect(result.current.sections[0]).toMatchObject({
    modifiedContent: 'on disk\n',
    saveConflict: true
  })
})

it('keeps unsaved edits when another file changes on disk before the tab is left', async () => {
  const { result, unmount } = await openReview()
  typeInEditedSection(result)
  act(() => result.current.requestSectionReload(1))
  unmount()
  const reopened = await openReview()
  expect(reopened.result.current.sections).toMatchObject([
    draft,
    { path: other.path, modifiedContent: 'on disk\n', dirty: false }
  ])
})

it('keeps the review of a file committed after its tab was reopened and before it was read', async () => {
  const closed = await openReview()
  const setOtherCollapsed = ({ result }: typeof closed, collapsed: boolean): void =>
    act(() =>
      result.current.setSections((sections) =>
        sections.map((section) =>
          section.path === other.path ? { ...section, collapsed } : section
        )
      )
    )
  setOtherCollapsed(closed, true)
  closed.unmount()

  const reopened = await openReview({ ...reviewFile, id: 'all-changes-reopened' })
  vi.stubGlobal('api', {
    git: { diff: async () => ({ ...savedDiff, originalContent: 'on disk\n' }) }
  })
  await act(async () => publishStatus([edited]))
  setOtherCollapsed(reopened, false)
  await act(async () => reopened.result.current.loadSection(1))

  expect(reopened.result.current.sections[1]).toMatchObject({
    originalContent: 'base\n',
    modifiedContent: 'on disk\n'
  })
})

// Data loss: a committed file has no diff left to read, so a rebuilt list would empty its review.
it('keeps a committed review while a new file is created, staged and committed', async () => {
  const { result, unmount } = await openReview(changesFile)
  const gitDiff = vi.fn(async () => ({ ...savedDiff, originalContent: 'on disk\n' }))
  vi.stubGlobal('api', { git: { diff: gitDiff } })
  const [editedSection, otherSection] = result.current.sections
  const { generation } = result.current

  await act(async () => publishStatus([other, created]))
  await waitFor(() => expect(result.current.sections[2]).toMatchObject({ loading: false }))
  await act(async () => publishStatus([other, { ...created, status: 'added', area: 'staged' }]))
  await waitFor(() =>
    expect(result.current.sections[2]).toMatchObject({ area: 'staged', loading: false })
  )
  await act(async () => publishStatus([other]))

  expect(result.current.sections).toHaveLength(3)
  expect(result.current.sections[0]).toBe(editedSection)
  expect(result.current.sections[1]).toBe(otherSection)
  expect(result.current.generation).toBe(generation)
  expect(gitDiff).toHaveBeenCalledTimes(2)

  // The new file is written again below the screen, then the tab is left and shown again.
  act(() => result.current.requestSectionReload(2))
  unmount()
  const reopened = await openReview(changesFile)
  await waitFor(() => expect(gitDiff).toHaveBeenCalledTimes(3))
  expect(reopened.result.current.sections[0]).toMatchObject({
    path: edited.path,
    originalContent: 'base\n'
  })
})

// Data loss: rereading the committed file once its draft is undone would empty its review.
it('keeps a committed review when a file is created while the review has a draft', async () => {
  const { result } = await openReview(changesFile)
  vi.stubGlobal('api', {
    git: { diff: async () => ({ ...savedDiff, originalContent: 'on disk\n' }) }
  })
  await act(async () => publishStatus([other]))
  typeInEditedSection(result)
  vi.useFakeTimers()
  await act(async () => publishStatus([other, created]))
  undoEditedSection(result)
  await act(() => vi.advanceTimersByTimeAsync(1000))

  expect(result.current.sections).toMatchObject([
    { path: edited.path, originalContent: 'base\n' },
    { path: other.path },
    { path: created.path, loading: false }
  ])
})

// Data loss: listing the drafted row twice would rebuild the list and empty the committed review.
it('keeps a committed review when a listed file with a draft moves to another area', async () => {
  const { result } = await openReview(changesFile)
  const added: GitStatusEntry = { ...created, status: 'added', area: 'unstaged' }
  await act(async () => publishStatus([other, added]))
  await waitFor(() => expect(result.current.sections[2]).toMatchObject({ loading: false }))
  vi.stubGlobal('api', {
    git: { diff: async () => ({ ...savedDiff, originalContent: 'on disk\n' }) }
  })
  act(() =>
    result.current.setSections((sections) =>
      sections.map((section) =>
        section.path === created.path
          ? { ...section, modifiedContent: 'draft\n', dirty: true }
          : section
      )
    )
  )
  vi.useFakeTimers()
  await act(async () => publishStatus([other, created]))
  await act(() => vi.advanceTimersByTimeAsync(1000))

  expect(result.current.sections).toMatchObject([
    { path: edited.path, originalContent: 'base\n' },
    { path: other.path },
    { path: created.path, modifiedContent: 'draft\n', dirty: true }
  ])
})

// Data loss: a reload left over from the status change would read the committed file as an empty diff.
it('keeps the review of a collapsed file whose status changed before it was committed', async () => {
  const stagedFiles: GitStatusEntry[] = [
    { ...edited, area: 'staged' },
    { ...other, area: 'staged' }
  ]
  const copied: GitStatusEntry = {
    path: 'copy.ts',
    oldPath: 'removed.ts',
    status: 'renamed',
    area: 'staged'
  }
  publishStatus(stagedFiles)
  const { result } = await openReview(
    { ...changesFile, combinedAreaFilter: 'staged', uncommittedEntriesSnapshot: stagedFiles },
    [0, 1, 2]
  )
  await act(async () => publishStatus([...stagedFiles, copied]))
  await waitFor(() => expect(result.current.sections[2]).toMatchObject({ loading: false }))
  const setCopyCollapsed = (collapsed: boolean): void =>
    act(() =>
      result.current.setSections((sections) =>
        sections.map((section) =>
          section.path === copied.path ? { ...section, collapsed } : section
        )
      )
    )
  setCopyCollapsed(true)
  await act(async () =>
    publishStatus([...stagedFiles, { ...copied, status: 'added', oldPath: undefined }])
  )
  vi.stubGlobal('api', {
    git: { diff: async () => ({ ...savedDiff, originalContent: 'on disk\n' }) }
  })
  await act(async () => publishStatus(stagedFiles))
  setCopyCollapsed(false)
  await act(async () => result.current.loadSection(2))

  expect(result.current.sections[2]).toMatchObject({
    status: 'added',
    originalContent: 'base\n',
    modifiedContent: 'on disk\n'
  })
})

// Data loss: a committed file has no diff left to read, so reading it again after a save would empty its review.
it.each([
  { area: 'unstaged', view: 'collapsed', shownText: 'saved\n' },
  { area: 'unstaged', view: 'hidden', shownText: 'saved\n' },
  { area: 'staged', view: 'collapsed', shownText: 'on disk\n' },
  { area: 'staged', view: 'hidden', shownText: 'on disk\n' }
] as const)(
  'keeps the review of $area files saved in their tab while $view, then committed',
  async ({ area, view, shownText }) => {
    const files: GitStatusEntry[] = [
      { ...edited, area },
      { ...other, area }
    ]
    const file = { ...changesFile, combinedAreaFilter: area, uncommittedEntriesSnapshot: files }
    publishStatus(files)
    let review = await openReview(file)
    const gitDiff = vi.fn(async () => ({ ...savedDiff, originalContent: 'saved\n' }))
    vi.stubGlobal('api', { git: { diff: gitDiff } })
    const setCollapsed = (collapsed: boolean): void =>
      act(() =>
        review.result.current.setSections((sections) =>
          sections.map((section) => ({ ...section, collapsed }))
        )
      )
    if (view === 'hidden') {
      review.unmount()
    } else {
      setCollapsed(true)
    }
    for (const { path } of files) {
      const tab = makeOpenFile({
        id: path,
        filePath: `/repo/${path}`,
        relativePath: path,
        worktreeId: reviewFile.worktreeId
      })
      act(() =>
        reloadOtherViewsAfterSave(tab, [tab.id], {
          content: 'saved\n',
          context: { target: { kind: 'local' }, expectedExecutionHostId: 'local' }
        })
      )
    }
    await act(async () => publishStatus([{ ...other, area }]))
    if (view === 'hidden') {
      review = await openReview(file, [0, 1], shownText)
    } else {
      setCollapsed(false)
    }
    vi.useFakeTimers()
    act(() => files.forEach((_, index) => review.result.current.loadSection(index)))
    await act(() => vi.advanceTimersByTimeAsync(1000))

    const kept = { originalContent: 'base\n', modifiedContent: shownText }
    expect(review.result.current.sections).toMatchObject([
      { path: edited.path, ...kept },
      { path: other.path, ...kept }
    ])
    expect(gitDiff).not.toHaveBeenCalled()
  }
)

// Wrong text: a workspace on two hosts has one id, so a save on the other host names the same file.
it.each(['shown', 'hidden'] as const)(
  'keeps the text of a %s review when the same file is saved on another host',
  async (view) => {
    publishStatus([edited, other])
    let review = await openReview()
    const gitDiff = vi.fn(async () => savedDiff)
    vi.stubGlobal('api', { git: { diff: gitDiff } })
    if (view === 'hidden') {
      review.unmount()
    }
    const tab = makeOpenFile({
      id: other.path,
      filePath: `/repo/${other.path}`,
      relativePath: other.path,
      worktreeId: reviewFile.worktreeId
    })
    act(() =>
      reloadOtherViewsAfterSave(tab, [tab.id], {
        content: 'saved on b\n',
        context: { target: { kind: 'local' }, expectedExecutionHostId: 'ssh:b' }
      })
    )
    if (view === 'hidden') {
      review = await openReview()
    }
    vi.useFakeTimers()
    act(() => review.result.current.loadSection(1))
    await act(() => vi.advanceTimersByTimeAsync(1000))

    expect(review.result.current.sections[1]).toMatchObject({ modifiedContent: 'on disk\n' })
    expect(gitDiff).not.toHaveBeenCalled()
  }
)
