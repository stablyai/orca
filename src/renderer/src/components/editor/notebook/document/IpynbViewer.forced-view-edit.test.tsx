// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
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
const fileContents = { [NOTEBOOK_PATH]: { content: loaded, isBinary: false } }

afterEach(() => {
  cleanup()
  useAppStore.getState().closeFile(NOTEBOOK_PATH)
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

function panelView() {
  const state = useAppStore.getState()
  const activeFile = state.openFiles.find((open) => open.id === NOTEBOOK_PATH)
  if (!activeFile) {
    throw new Error('notebook tab is not open')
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

  render(
    <TooltipProvider>
      {/* Why: Monaco, loaded with the viewer, rejects key presses that reach its window listener. */}
      <div onKeyDown={(event) => event.stopPropagation()}>
        <NotebookTab />
      </div>
    </TooltipProvider>
  )
  await act(async () => {})

  await user.click(screen.getAllByRole('button', { name: 'Delete cell' })[0])

  const draft = useAppStore.getState().editorDrafts[NOTEBOOK_PATH]
  expect(draft).toBeDefined()
  expect(draft).not.toBe(loaded)
  // The unsaved edit came from this view, so it doesn't turn Source back on.
  expect(panelView()).toMatchObject({ mdViewMode: 'rich', isNotebookSourceTooLarge: true })
})
