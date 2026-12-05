// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as NotebookFileSizeLimit from '../../../../../../shared/editor/notebooks/notebook-file-size-limit'
import IpynbViewer from './IpynbViewer'

vi.hoisted(() => {
  // The kernel store subscribes to kernel frames when the viewer's module graph loads.
  Object.assign(window, { api: { notebook: { onKernelFrame: () => () => {} } } })
})
// Why: past-the-limit text would mean a 50 MiB string; the threshold itself is covered by the
// panel render model's tests. The copy still reads the real limit.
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

afterEach(cleanup)

const NOTEBOOK_PATH = '/project/train.ipynb'
// Cut off mid-document: not valid JSON.
const oversizedInvalid = `{"cells": [${' '.repeat(OVERSIZED_CHARS)}`
const oversizedValid = JSON.stringify({
  nbformat: 4,
  nbformat_minor: 5,
  metadata: { padding: ' '.repeat(OVERSIZED_CHARS) },
  cells: []
})
const smallValid = '{"nbformat":4,"nbformat_minor":5,"metadata":{},"cells":[]}'

const EXTERNAL_FIX =
  "It's over 50 MB, too large to fix in Orca. Fix it in an external editor, then reopen it."
const UNSAVED_FIX =
  "Your unsaved changes aren't valid notebook JSON, and the file is over 50 MB, too large to fix in Orca. Save them, then fix the file in an external editor, or reload from disk to discard them."
const SOURCE_FIX = 'Switch to Source to fix it.'

/** `content` is what the tab shows (unsaved edits when they differ from `loadedContent`). */
async function renderNotebook(content: string, loadedContent: string) {
  const onContentChange = vi.fn()
  const onDirtyStateHint = vi.fn()
  const onSave = vi.fn(() => Promise.resolve(true))
  const { container } = render(
    <TooltipProvider>
      {/* Why: Monaco, loaded with the viewer, rejects key presses that reach its window listener. */}
      <div onKeyDown={(event) => event.stopPropagation()}>
        <IpynbViewer
          content={content}
          loadedContent={loadedContent}
          fileId={NOTEBOOK_PATH}
          filePath={NOTEBOOK_PATH}
          worktreeId="wt"
          scrollCacheKey="notebook"
          onContentChange={onContentChange}
          onDirtyStateHint={onDirtyStateHint}
          onSave={onSave}
        />
      </div>
    </TooltipProvider>
  )
  await act(async () => {})
  return { container, onContentChange, onDirtyStateHint, onSave }
}

it('sends an oversized invalid file to an external editor, with no way to edit or save it here', async () => {
  const { container, onContentChange, onDirtyStateHint, onSave } = await renderNotebook(
    oversizedInvalid,
    oversizedInvalid
  )

  expect(screen.getByText("train.ipynb isn't a valid notebook")).toBeTruthy()
  expect(screen.getByText(EXTERNAL_FIX)).toBeTruthy()
  expect(screen.queryByText(SOURCE_FIX)).toBeNull()
  // Nothing here edits or saves: no cell, no control, and the save shortcut does nothing.
  expect(container.querySelector('button, textarea, [contenteditable], [tabindex]')).toBeNull()
  const view = container.querySelector('div > div') ?? container
  fireEvent.keyDown(view, { key: 's', metaKey: true })
  fireEvent.keyDown(view, { key: 's', ctrlKey: true })
  await act(async () => {})
  expect(onSave).not.toHaveBeenCalled()
  expect(onContentChange).not.toHaveBeenCalled()
  expect(onDirtyStateHint).not.toHaveBeenCalledWith(true)
})

it('points an oversized invalid unsaved draft to Source while the file on disk is small enough for it', async () => {
  await renderNotebook(oversizedInvalid, smallValid)
  expect(screen.getByText('Unable to render notebook')).toBeTruthy()
  expect(screen.getByText(SOURCE_FIX)).toBeTruthy()
  expect(screen.queryByText(EXTERNAL_FIX)).toBeNull()
  expect(screen.queryByText(UNSAVED_FIX)).toBeNull()
})

it('says the unsaved edits are what is invalid when the file on disk is too large for Source', async () => {
  await renderNotebook(oversizedInvalid, oversizedValid)
  expect(screen.getByText("train.ipynb isn't a valid notebook")).toBeTruthy()
  expect(screen.getByText(UNSAVED_FIX)).toBeTruthy()
  expect(screen.queryByText(EXTERNAL_FIX)).toBeNull()
  expect(screen.queryByText(SOURCE_FIX)).toBeNull()
})

it('keeps the parse error for a small invalid notebook and points it to Source', async () => {
  await renderNotebook('{"cells": [', '{"cells": [')
  expect(screen.getByText('Unable to render notebook')).toBeTruthy()
  expect(screen.getByText(SOURCE_FIX)).toBeTruthy()
  expect(screen.queryByText(/valid notebook$/)).toBeNull()
})
