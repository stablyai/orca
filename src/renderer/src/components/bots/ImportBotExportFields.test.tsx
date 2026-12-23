// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

import { ImportBotExportFields } from './ImportBotExportFields'

const writeClipboardText = vi.fn()

beforeEach(() => {
  vi.stubGlobal('api', { ui: { writeClipboardText } })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('keeps a wrapped native clipboard failure out of the toast', async () => {
  writeClipboardText.mockRejectedValue(
    new Error(
      "Error invoking remote method 'clipboard:writeText': Error: Too many pending clipboard writes"
    )
  )
  render(
    <ImportBotExportFields value={{ folder: null, files: [], reply: '' }} onChange={vi.fn()} />
  )

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }))
  })

  expect(toastError).toHaveBeenCalledWith('Failed to copy message', { description: undefined })
})
