// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type * as NotebookFileSizeLimit from '../../../../../../shared/editor/notebooks/notebook-file-size-limit'
import { useEditorContentChangeHandler } from '../../model-lifetime/buffer-text/use-editor-content-change-handler'
import { getEditorPanelRenderModel } from '../../panel/editor-panel-render-model'
import IpynbViewer from './IpynbViewer'

vi.hoisted(() => {
  // The kernel store subscribes to kernel frames when the viewer's module graph loads.
  Object.assign(window, { api: { notebook: { onKernelFrame: () => () => {} } } })
})
// Why: past-the-limit text would mean a 50 MiB string; the threshold itself is covered by the
// panel render model's tests.
const OVERSIZED_CHARS = vi.hoisted(() => 64)
vi.mock(
  '../../../../../../shared/editor/notebooks/notebook-file-size-limit',
  async (importOriginal) => ({
    ...(await importOriginal<typeof NotebookFileSizeLimit>()),
    isNotebookSourceUnavailable: (loaded: string | undefined, hasUnsavedSourceEdits: boolean) =>
      (loaded?.length ?? 0) > OVERSIZED_CHARS && !hasUnsavedSourceEdits
  })
)
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

const NOTEBOOK_PATH = '/project/train.ipynb'
const codeCell = (source: string) => ({
  cell_type: 'code',
  execution_count: null,
  metadata: {},
  outputs: [],
  source
})
const loaded = JSON.stringify({
  nbformat: 4,
  nbformat_minor: 5,
  metadata: { padding: ' '.repeat(OVERSIZED_CHARS) },
  cells: [codeCell('a = 1'), codeCell('b = 2')]
})
// A second tab on the same file shares its unsaved draft with the first.
const SIBLING_TAB = 'sibling-tab'
const fileContents = {
  [NOTEBOOK_PATH]: { content: loaded, isBinary: false },
  [SIBLING_TAB]: { content: loaded, isBinary: false }
}

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

/** The open tab as the editor panel wires it: the viewer's edits go through the real handler. */
function NotebookTab(): React.JSX.Element {
  const file = useAppStore((s) => s.openFiles.find((open) => open.id === NOTEBOOK_PATH) ?? null)
  const draft = useAppStore((s) => s.editorDrafts[NOTEBOOK_PATH])
  const handleContentChange = useEditorContentChangeHandler({ fileContents, diffContents: {} })
  return (
    <IpynbViewer
      content={draft ?? loaded}
      loadedContent={loaded}
      fileId={NOTEBOOK_PATH}
      filePath={NOTEBOOK_PATH}
      worktreeId="wt"
      scrollCacheKey="notebook"
      onContentChange={(content) => handleContentChange(file, content)}
      onDirtyStateHint={() => {}}
      onSave={() => Promise.resolve(true)}
    />
  )
}

async function renderNotebookTab(): Promise<void> {
  render(
    <TooltipProvider>
      {/* Why: Monaco, loaded with the viewer, rejects key presses that reach its window listener,
          and its clipboard workaround rejects a click that follows an earlier test's click. */}
      <div
        onKeyDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      >
        <NotebookTab />
      </div>
    </TooltipProvider>
  )
  await act(async () => {})
}

function panelView(tabId = NOTEBOOK_PATH) {
  const state = useAppStore.getState()
  const activeFile = state.openFiles.find((open) => open.id === tabId)
  if (!activeFile) {
    throw new Error(`tab ${tabId} is not open`)
  }
  return getEditorPanelRenderModel({
    activeFile,
    fileContents,
    editorDrafts: state.editorDrafts,
    gitStatusEntries: undefined,
    gitBranchEntries: undefined,
    markdownViewMode: state.markdownViewMode,
    markdownRichModeSizeOverridden: false,
    isChangesMode: false,
    canOpenWorkspaceFileBrowser: true
  })
}

it('keeps a forced notebook view after a cell edit there, with Source still off', async () => {
  const user = userEvent.setup()
  const store = useAppStore.getState()
  store.openFile({
    filePath: NOTEBOOK_PATH,
    relativePath: 'train.ipynb',
    worktreeId: 'wt',
    language: 'notebook',
    mode: 'edit'
  })
  // The tab was last in Source; the file it reads back is too large for it, which forces this view.
  store.setMarkdownViewMode(NOTEBOOK_PATH, 'source')
  expect(panelView()).toMatchObject({ mdViewMode: 'rich', isNotebookSourceTooLarge: true })

  await renderNotebookTab()
  await user.click(screen.getAllByRole('button', { name: 'Delete cell' })[0])

  const draft = useAppStore.getState().editorDrafts[NOTEBOOK_PATH]
  expect(draft).toBeDefined()
  expect(draft).not.toBe(loaded)
  // The unsaved edit came from this view, so it doesn't turn Source back on.
  expect(panelView()).toMatchObject({ mdViewMode: 'rich', isNotebookSourceTooLarge: true })
})

/** Two tabs on the one file, sharing a draft; the second was last in Source. */
function openTwoTabs(): void {
  // Why: tabs share a draft only once their worktree resolves to a host.
  useAppStore.setState({
    worktreesByRepo: {
      repo: [makeWorktree({ id: 'wt', repoId: 'repo', path: '/project', hostId: 'local' })]
    }
  })
  const tab = {
    filePath: NOTEBOOK_PATH,
    relativePath: 'train.ipynb',
    worktreeId: 'wt',
    language: 'notebook',
    mode: 'edit' as const,
    isDirty: false
  }
  useAppStore.setState({
    openFiles: [
      { id: NOTEBOOK_PATH, ...tab },
      { id: SIBLING_TAB, ...tab }
    ]
  })
  useAppStore.getState().setMarkdownViewMode(SIBLING_TAB, 'source')
  expect(useAppStore.getState().editorBufferIdOf[SIBLING_TAB]).toBe(
    useAppStore.getState().editorBufferIdOf[NOTEBOOK_PATH]
  )
}

it('keeps a second tab on the file out of Source after an edit in the first tab', async () => {
  const user = userEvent.setup()
  openTwoTabs()
  // Too large for Source, the second tab shows the notebook view too.
  expect(panelView(SIBLING_TAB)).toMatchObject({
    mdViewMode: 'rich',
    isNotebookSourceTooLarge: true
  })

  await renderNotebookTab()
  await user.click(screen.getAllByRole('button', { name: 'Delete cell' })[0])

  // The draft reaches the second tab, but no Source edit was made there.
  expect(useAppStore.getState().editorDrafts[SIBLING_TAB]).toBe(
    useAppStore.getState().editorDrafts[NOTEBOOK_PATH]
  )
  expect(panelView(SIBLING_TAB)).toMatchObject({
    mdViewMode: 'rich',
    isNotebookSourceTooLarge: true
  })
})

it('leaves a second tab in Source when it holds unsaved Source edits of its own', async () => {
  const user = userEvent.setup()
  openTwoTabs()
  // Typed in Source before the file on disk grew past the limit: Source stays on there.
  const sourceEdit = loaded.replace('a = 1', 'a = 10')
  useAppStore.getState().setEditorDraft(SIBLING_TAB, sourceEdit)
  expect(panelView(SIBLING_TAB)).toMatchObject({
    mdViewMode: 'source',
    isNotebookSourceTooLarge: false
  })

  await renderNotebookTab()
  await user.click(screen.getAllByRole('button', { name: 'Delete cell' })[0])

  expect(useAppStore.getState().editorDrafts[SIBLING_TAB]).not.toBe(sourceEdit)
  expect(useAppStore.getState().markdownViewMode[SIBLING_TAB]).toBe('source')
  expect(panelView(SIBLING_TAB)).toMatchObject({
    mdViewMode: 'source',
    isNotebookSourceTooLarge: false
  })
})
