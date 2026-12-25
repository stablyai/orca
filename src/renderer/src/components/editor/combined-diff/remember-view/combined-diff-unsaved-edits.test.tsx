// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { DiffSectionItem } from '../../diff/sections/DiffSectionItem'
import { useCombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import { useCombinedDiffSectionLoader } from '../load-sections/use-combined-diff-section-loader'
import { useCombinedDiffSectionRetry } from '../load-sections/use-combined-diff-section-retry'
import { useCombinedDiffStaleBaselineRefresh } from '../load-sections/use-combined-diff-stale-baseline-refresh'
import { useCombinedDiffSectionRowKeys } from '../resolve-changes/use-combined-diff-section-row-keys'
import { useCombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import { clearCombinedDiffViewMemory } from './combined-diff-view-cache'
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
    context: { target: { kind: 'local' }, worktreePath: '/repo' },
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

function publishStatus(entries: GitStatusEntry[]): void {
  useAppStore
    .getState()
    .setGitStatus(reviewFile.worktreeId, { entries, conflictOperation: 'unknown' })
}

async function openReview(file = reviewFile) {
  const view = renderHook(() => {
    const [sections, setSections] = useState<DiffSection[]>([])
    const [sectionHeights, setSectionHeights] = useState<Record<number, number>>({})
    const [generation, setGeneration] = useState(0)
    const gitStatusEntries = useAppStore((state) => state.gitStatusByWorktree[file.worktreeId])
    const [viewSeed] = useState(() => readCombinedDiffViewSeed(file.id, file.worktreeId))
    const [viewSeedConsumed, setViewSeedConsumed] = useState(viewSeed.unsavedEntries.length === 0)
    const markViewSeedConsumed = useCallback(() => setViewSeedConsumed(true), [])
    const registry = useCombinedDiffSectionLoadRegistry(sections)
    const entrySet = useCombinedDiffEntrySet({
      file,
      gitStatusEntries,
      liveBranchEntries: [],
      sectionsRef: registry.sectionsRef,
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
      viewSeed,
      onViewSeedConsumed: markViewSeedConsumed,
      viewStateKey: file.id
    })
    useCombinedDiffSectionLoader({
      entrySet,
      file,
      isVisible: true,
      generation,
      registry,
      sectionCount: sections.length,
      setSectionHeights,
      setSections
    })
    // No virtualizer here: every row counts as on screen, so reloads are not deferred to mount.
    registry.renderedIndicesRef.current = new Set(sections.keys())
    const { baselineReloads } = useCombinedDiffSectionRowKeys({ generation, sections })
    useCombinedDiffStaleBaselineRefresh({ baselineReloads, registry })
    const { requestSectionReload } = useCombinedDiffSectionRetry({
      invalidateViewStateCache,
      registry,
      setSectionHeights,
      setSections
    })
    useCombinedDiffViewPersist({
      combinedGitStatusSignature: '',
      entryCount: entrySet.entries.length,
      entrySignature: entrySet.entrySignature,
      loadedIndicesRef: registry.loadedIndicesRef,
      memoryLeaseRef,
      scrollContainerRef: { current: null },
      sectionHeights,
      sections,
      viewStateKey: file.id
    })
    return { sections, setSections, requestSectionReload }
  })
  await waitFor(() =>
    expect(view.result.current.sections).toMatchObject([
      { path: edited.path, loading: false },
      { path: other.path, modifiedContent: 'on disk\n' }
    ])
  )
  return view
}

/** What typing in a section's editor records. */
function typeInEditedSection({ current }: Awaited<ReturnType<typeof openReview>>['result']): void {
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
  clearCombinedDiffViewMemory()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
  monaco.editor.getModels().forEach((model) => model.dispose())
})

it('keeps unsaved edits when another file in the diff is staged', async () => {
  const { result } = await openReview()
  typeInEditedSection(result)
  await act(async () => publishStatus([edited, { ...other, area: 'staged' }]))
  expect(result.current.sections).toMatchObject([draft, { path: other.path, area: 'staged' }])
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

it.each(['before', 'after'])(
  'keeps unsaved edits when the edited file is staged %s the tab is left',
  async (moment) => {
    const { result, unmount } = await openReview()
    typeInEditedSection(result)
    const stage = () => act(async () => publishStatus([{ ...edited, area: 'staged' }, other]))
    if (moment === 'before') {
      await stage()
    }
    unmount()
    if (moment === 'after') {
      await stage()
    }
    const reopened = await openReview()
    expect(reopened.result.current.sections).toMatchObject([draft, { path: other.path }])
  }
)

it.each([
  ['staged when the review opened', [{ ...edited, area: 'staged' as const }, other]],
  ['listed from live Git status', undefined]
])('keeps unsaved edits when a file %s is staged again', async (_case, snapshot) => {
  const { result } = await openReview({ ...reviewFile, uncommittedEntriesSnapshot: snapshot })
  typeInEditedSection(result)
  await act(async () => publishStatus([{ ...edited, area: 'staged' }, other]))
  expect(result.current.sections).toContainEqual(
    expect.objectContaining({ ...draft, area: 'unstaged' })
  )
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
  act(() =>
    view.result.current.setSections((sections) =>
      sections.map((section) =>
        section.path === edited.path
          ? { ...section, modifiedContent: 'on disk\n', dirty: false }
          : section
      )
    )
  )
  return { ...view, gitDiff }
}

it('reloads a staged file once its unsaved edit is undone', async () => {
  const { result } = await stageThenUndoEdit(async () => ({
    ...savedDiff,
    originalContent: 'on disk\n'
  }))
  await waitFor(() =>
    expect(result.current.sections[0]).toMatchObject({
      path: edited.path,
      originalContent: 'on disk\n',
      dirty: false
    })
  )
  expect(result.current.sections[0]?.baselineStale).toBeUndefined()
})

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

it('does not bring back a saved draft once its remounted list has emptied', async () => {
  const liveFile = { ...reviewFile, uncommittedEntriesSnapshot: undefined }
  const { result, unmount } = await openReview(liveFile)
  typeInEditedSection(result)
  unmount()
  const reopened = await openReview(liveFile)
  act(() =>
    reopened.result.current.setSections((sections) =>
      sections.map((section) => ({ ...section, dirty: false }))
    )
  )
  await act(async () => publishStatus([]))
  const added: GitStatusEntry = { ...edited, path: 'added.ts' }
  await act(async () => publishStatus([added]))
  expect(reopened.result.current.sections).toMatchObject([{ path: added.path }])
})

const noDispose = () => ({ dispose: () => {} })

/**
 * A code editor as the section uses it, over a real Monaco text model. Monaco's own editors
 * start a web worker, which this test environment cannot load.
 */
function editorOver(model: monaco.editor.ITextModel) {
  const container = document.createElement('div')
  return {
    getModel: () => model,
    getValue: () => model.getValue(),
    onDidChangeModelContent: (listener: () => void) => model.onDidChangeContent(listener),
    onDidChangeModel: noDispose,
    onDidContentSizeChange: noDispose,
    onDidDispose: noDispose,
    onDidChangeConfiguration: noDispose,
    getRawOptions: () => ({}),
    updateOptions: () => {},
    getContainerDomNode: () => container,
    getAction: () => null
  }
}

/** Renders the edited file's section as All Changes does; returns its modified model. */
function mountEditedSection({ current }: Awaited<ReturnType<typeof openReview>>['result']) {
  const [section] = current.sections
  render(
    <DiffSectionItem
      section={section}
      index={0}
      isBranchMode={false}
      sideBySide={false}
      isDark={false}
      sectionHeight={undefined}
      loadSection={() => {}}
      retrySection={() => {}}
      toggleSection={() => {}}
      openSection={() => {}}
      openSectionTitle="Open"
      setSectionHeights={() => {}}
      setSections={current.setSections}
      modifiedEditorsRef={{ current: new Map() }}
      handleSectionSaveRef={{ current: async () => {} }}
    />
  )
  const modified = monaco.editor.createModel(section.modifiedContent)
  const diffEditor = {
    getOriginalEditor: () => editorOver(monaco.editor.createModel(section.originalContent)),
    getModifiedEditor: () => editorOver(modified),
    getContainerDomNode: () => document.createElement('div'),
    onDidUpdateDiff: noDispose,
    getLineChanges: () => null
  }
  act(() => sectionBody.onMount?.(diffEditor, monaco))
  return modified
}

it('reloads a file with mixed line endings once a typed edit is undone in it', async () => {
  const mixed = { ...savedDiff, modifiedContent: 'on disk\r\nand LF\n' }
  vi.stubGlobal('api', {
    git: {
      diff: async (args: { filePath: string }) =>
        args.filePath === edited.path ? mixed : savedDiff
    }
  })
  const { result } = await openReview()
  // Monaco must start from the loaded mixed text, clean, for the undo to land back on it.
  expect(result.current.sections[0]).toMatchObject({
    dirty: false,
    modifiedContent: mixed.modifiedContent,
    diffResult: { modifiedContent: mixed.modifiedContent }
  })
  const model = mountEditedSection(result)

  act(() => {
    model.pushEditOperations([], [{ range: new monaco.Range(1, 1, 1, 1), text: 'x' }], () => null)
  })
  // The file changes on disk under a real edit; Git status revalidation asks for a reload.
  const newer = { ...mixed, modifiedContent: `${mixed.modifiedContent}newer\n` }
  vi.stubGlobal('api', { git: { diff: async () => newer } })
  act(() => result.current.requestSectionReload(0))
  expect(result.current.sections[0]).toMatchObject({ dirty: true, baselineStale: true })

  act(() => {
    model.undo()
  })
  // Monaco holds the loaded text with one line ending now; nothing is left to save.
  expect(result.current.sections[0]).toMatchObject({ dirty: false })
  await waitFor(() =>
    expect(result.current.sections[0]).toMatchObject({ modifiedContent: newer.modifiedContent })
  )
})
