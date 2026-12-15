// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../shared/clipboard/clipboard-text'
import { AgentCommandFailedDialog } from './AgentCommandFailedDialog'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))

let writeClipboardText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>

beforeEach(() => {
  toastError.mockReset()
  writeClipboardText = vi.fn<(text: string) => Promise<void>>(async () => {})
  vi.stubGlobal('api', { ui: { writeClipboardText } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderDialog(): void {
  render(
    <AgentCommandFailedDialog
      open
      onOpenChange={() => {}}
      title="Couldn't update the agent"
      description="The update failed."
      error="boom"
    />
  )
}

it('reports a clipboard write failure from Copy error without an unhandled rejection', async () => {
  writeClipboardText.mockRejectedValue(
    new Error(
      `Error invoking remote method 'clipboard:writeText': Error: ${CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR}`
    )
  )
  renderDialog()

  fireEvent.click(screen.getByRole('button', { name: 'Copy error' }))

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith('Couldn’t copy the error.', {
      description: 'The text is too large to copy.'
    })
  )
  expect(screen.getByRole('button', { name: 'Copy error' })).toBeTruthy()
})

it('shows Copied after a successful write', async () => {
  renderDialog()

  fireEvent.click(screen.getByRole('button', { name: 'Copy error' }))

  await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy())
  expect(writeClipboardText).toHaveBeenCalledWith('boom')
  expect(toastError).not.toHaveBeenCalled()
})
