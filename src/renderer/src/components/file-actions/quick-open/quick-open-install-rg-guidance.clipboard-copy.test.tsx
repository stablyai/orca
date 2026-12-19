// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../shared/clipboard/clipboard-text'
import { QuickOpenInstallRgGuidance } from './quick-open-install-rg-guidance'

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

function renderGuidance(): void {
  render(
    <QuickOpenInstallRgGuidance reason="limit" command="brew install ripgrep" guidance={null} />
  )
}

it('reports a clipboard write failure from Copy install command without an unhandled rejection', async () => {
  writeClipboardText.mockRejectedValue(
    new Error(
      `Error invoking remote method 'clipboard:writeText': Error: ${CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR}`
    )
  )
  renderGuidance()

  fireEvent.click(screen.getByRole('button', { name: 'Copy install command' }))

  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith('Failed to copy command.', {
      description: 'The text is too large to copy.'
    })
  )
  expect(screen.queryByRole('button', { name: 'Copy install command' })).toBeTruthy()
})

it('shows Copied after a successful write', async () => {
  renderGuidance()

  fireEvent.click(screen.getByRole('button', { name: 'Copy install command' }))

  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Copy install command' }).textContent).toContain(
      'Copied'
    )
  )
  expect(writeClipboardText).toHaveBeenCalledWith('brew install ripgrep')
  expect(toastError).not.toHaveBeenCalled()
})
