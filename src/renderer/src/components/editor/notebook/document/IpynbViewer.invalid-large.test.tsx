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
    isNotebookTextTooLarge: (text: string | undefined) => (text?.length ?? 0) > OVERSIZED_CHARS
  })
)
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

afterEach(cleanup)

const NOTEBOOK_PATH = '/project/train.ipynb'

async function renderNotebook(content: string) {
  const onContentChange = vi.fn()
  const onDirtyStateHint = vi.fn()
  const onSave = vi.fn(() => Promise.resolve(true))
  const { container } = render(
    <TooltipProvider>
      {/* Why: Monaco, loaded with the viewer, rejects key presses that reach its window listener. */}
      <div onKeyDown={(event) => event.stopPropagation()}>
        <IpynbViewer
          content={content}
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

it('names an oversized invalid notebook and sends it to an external editor, with no way to save', async () => {
  // Past the Source limit and cut off mid-document: not valid JSON.
  const { container, onContentChange, onDirtyStateHint, onSave } = await renderNotebook(
    `{"cells": [${' '.repeat(OVERSIZED_CHARS)}`
  )

  expect(screen.getByText("train.ipynb isn't a valid notebook")).toBeTruthy()
  expect(
    screen.getByText(
      "It's over 50 MB, too large to fix in Orca. Fix it in an external editor, then reopen it."
    )
  ).toBeTruthy()
  // Nothing here edits or saves: no cell, no control, and the save shortcut does nothing.
  expect(container.querySelector('button, textarea, [contenteditable], [tabindex]')).toBeNull()
  fireEvent.keyDown(container.querySelector('div > div') ?? container, { key: 's', metaKey: true })
  fireEvent.keyDown(container.querySelector('div > div') ?? container, { key: 's', ctrlKey: true })
  await act(async () => {})
  expect(onSave).not.toHaveBeenCalled()
  expect(onContentChange).not.toHaveBeenCalled()
  expect(onDirtyStateHint).not.toHaveBeenCalledWith(true)
})

it('keeps the parse error for an invalid notebook small enough to fix in Source', async () => {
  await renderNotebook('{"cells": [')
  expect(screen.getByText('Unable to render notebook')).toBeTruthy()
  expect(screen.queryByText(/valid notebook$/)).toBeNull()
})
