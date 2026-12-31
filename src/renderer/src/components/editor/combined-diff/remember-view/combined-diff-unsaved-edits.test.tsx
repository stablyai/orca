// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { useCallback, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { useAppStore } from '@/store'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { useDiffCommentDraftZone } from '../../../diff-comments/diff-comment-draft-zone'
import { diffSectionModelPathBase } from '../../diff/sections/diff-section-model-path'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { useCombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import { useCombinedDiffSectionLoader } from '../load-sections/use-combined-diff-section-loader'
import { useCombinedDiffSectionRetry } from '../load-sections/use-combined-diff-section-retry'
import { useCombinedDiffStaleBaselineRefresh } from '../load-sections/use-combined-diff-stale-baseline-refresh'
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
      readCombinedDiffViewSeed(file.id, file.worktreeId, succession)
    )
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
      succession,
      viewSeed,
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
    const { modifiedEditorsRef } = registry
    return { sections, setSections, loadSection, requestSectionReload, modifiedEditorsRef }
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
  monaco.editor.getEditors().forEach((editor) => editor.dispose())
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

/** Shows text in the first row's editor, then lets an agent change the file. */
async function reloadUnderEditor(
  text: string,
  prepare?: (editor: monaco.editor.IStandaloneCodeEditor) => void
) {
  stubCanvasMeasureText()
  const { result } = await openReview()
  // The canvas stub cannot paint an overview ruler.
  const editor = monaco.editor.create(document.createElement('div'), {
    model: monaco.editor.createModel(text, 'plaintext'),
    overviewRulerLanes: 0
  })
  result.current.modifiedEditorsRef.current.set(0, editor)
  prepare?.(editor)
  // Focus would paint the editor, which the canvas stub cannot do either.
  vi.spyOn(editor, 'hasTextFocus').mockReturnValue(true)
  vi.stubGlobal('api', {
    git: { diff: async () => ({ ...savedDiff, modifiedContent: 'agent\n' }) }
  })
  act(() => result.current.requestSectionReload(0))
  await waitFor(() =>
    expect(result.current.sections[0]).toMatchObject({ modifiedContent: 'agent\n' })
  )
  return result.current.sections[0]
}

function openNote(editor: monaco.editor.IStandaloneCodeEditor): void {
  const { result } = renderHook(() =>
    useDiffCommentDraftZone({ editor, onCreateComment: async () => true })
  )
  act(() => result.current.onAddCommentClickRef.current({ lineNumber: 1, top: 0 }))
}

// Data loss: panes share a row's model, so taking the new text here would drop the other pane's draft.
it('gives a row a new editor when its editor shows a draft typed in another pane', async () => {
  expect(await reloadUnderEditor(draft.modifiedContent)).toMatchObject({ contentGeneration: 1 })
})

// Data loss: a kept editor leaves an open note on its old line number, so it is stored on other code.
it('gives a row a new editor while a note is open in it', async () => {
  const section = await reloadUnderEditor(savedDiff.modifiedContent, openNote)
  expect(section).toMatchObject({ contentGeneration: 1 })
})

// Data loss: the new editor showed the other pane's draft as the agent's text, so a save undid the agent's change.
it('gives a row a new editor apart from a draft another pane typed under the next model path', async () => {
  const unregister = editorModelRegistry.register(monaco)
  try {
    const row = { area: edited.area, key: 'unstaged:edited.ts' }
    const path = diffSectionModelPathBase(row, reviewFile.worktreeId, reviewFile.id, 1)
    const otherPane = monaco.editor.createModel(
      draft.modifiedContent,
      'plaintext',
      monaco.Uri.parse(`${path}:modified`)
    )
    const section = await reloadUnderEditor(savedDiff.modifiedContent, openNote)
    expect(section).toMatchObject({ key: row.key, contentGeneration: 2 })
    expect(otherPane.getValue()).toBe(draft.modifiedContent)
  } finally {
    unregister()
  }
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
