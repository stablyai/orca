// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../shared/clipboard/clipboard-text'
import { translate } from '@/i18n/i18n'
import { SelectedTextCopyMenu } from './SelectedTextCopyMenu'

const { toastError, toastSuccess } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: toastError, success: toastSuccess }
}))

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

function renderMenu(): void {
  render(
    <SelectedTextCopyMenu>
      <p>selected text here</p>
    </SelectedTextCopyMenu>
  )
  const textNode = screen.getByText('selected text here').firstChild
  vi.spyOn(window, 'getSelection').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getSelection only reads these members
    {
      rangeCount: 1,
      anchorNode: textNode,
      focusNode: textNode,
      toString: () => 'selected text'
    } as unknown as Selection
  )
}

function openAndCopy(): void {
  renderMenu()
  fireEvent.contextMenu(screen.getByText('selected text here'))
  fireEvent.click(
    screen.getByRole('button', {
      name: translate('auto.components.SelectedTextCopyMenu.9b40d7b018', 'Copy')
    })
  )
}

describe('SelectedTextCopyMenu clipboard copy', () => {
  const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    writeClipboardText.mockReset().mockResolvedValue(undefined)
    Reflect.set(window, 'api', { ui: { writeClipboardText } })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'api')
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('toasts a failed selected-text copy without an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    writeClipboardText.mockRejectedValue(new Error('xclip exited with 1'))

    openAndCopy()

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
    )
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('selected text')
    expect(toastSuccess).not.toHaveBeenCalled()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
  })

  it('explains a too-large selected-text copy through the IPC wrapper', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    openAndCopy()

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", {
        description: 'The text is too large to copy.'
      })
    )
  })

  it('copies selected text without a failure toast when the write succeeds', async () => {
    openAndCopy()

    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('selected text'))
    expect(toastError).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
  })
})
