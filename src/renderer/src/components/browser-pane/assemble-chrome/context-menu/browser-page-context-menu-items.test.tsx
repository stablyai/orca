// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-text'
import type { BrowserPageContextMenuState } from '../../describe-page/browser-page-types'

const { toastError, toastSuccess } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: {
    error: toastError,
    success: toastSuccess
  }
}))

import {
  BrowserPageContextMenuItems,
  type BrowserPageContextMenuActions
} from './browser-page-context-menu-items'

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

function makeMenu(overrides: Partial<BrowserPageContextMenuState>): BrowserPageContextMenuState {
  return {
    x: 0,
    y: 0,
    pagePoint: { x: 0, y: 0 },
    pageUrl: 'https://example.com/page',
    linkUrl: null,
    selectionText: '',
    editable: null,
    image: null,
    ...overrides
  }
}

function makeActions(): BrowserPageContextMenuActions {
  return {
    edit: vi.fn(),
    openInNewTab: vi.fn(),
    externalUrl: () => null,
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn()
  }
}

describe('BrowserPageContextMenuItems clipboard copies', () => {
  const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    writeClipboardText.mockReset().mockResolvedValue(undefined)
    Reflect.set(window, 'api', { ui: { writeClipboardText } })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'api')
    vi.clearAllMocks()
  })

  it.each([
    {
      label: 'Copy Link Address',
      menu: makeMenu({ linkUrl: 'https://example.com/link' }),
      expected: 'https://example.com/link'
    },
    {
      label: 'Copy Image Address',
      menu: makeMenu({ image: { url: 'https://example.com/cat.png', canCopy: true } }),
      expected: 'https://example.com/cat.png'
    },
    {
      label: 'Copy Page URL',
      menu: makeMenu({ pageUrl: 'https://example.com/page' }),
      expected: 'https://example.com/page'
    }
  ])(
    'toasts a failed $label copy without an unhandled rejection',
    async ({ label, menu, expected }) => {
      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)
      writeClipboardText.mockRejectedValue(new Error('xclip exited with 1'))
      const onClose = vi.fn()

      render(
        <BrowserPageContextMenuItems
          menu={menu}
          canGoBack={false}
          canGoForward={false}
          actions={makeActions()}
          onClose={onClose}
        />
      )
      fireEvent.click(screen.getByRole('menuitem', { name: label }))

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith('Failed to copy link', { description: undefined })
      )
      expect(writeClipboardText).toHaveBeenCalledWith(expected)
      expect(onClose).toHaveBeenCalled()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).not.toHaveBeenCalled()
      process.off('unhandledRejection', unhandled)
    }
  )

  it('explains a too-large selection copy through the IPC wrapper', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    render(
      <BrowserPageContextMenuItems
        menu={makeMenu({ selectionText: 'selected page text' })}
        canGoBack={false}
        canGoForward={false}
        actions={makeActions()}
        onClose={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }))

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", {
        description: 'The text is too large to copy.'
      })
    )
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('keeps the successful link copy quiet and writes the link once', async () => {
    const onClose = vi.fn()
    render(
      <BrowserPageContextMenuItems
        menu={makeMenu({ linkUrl: 'https://example.com/link' })}
        canGoBack={false}
        canGoForward={false}
        actions={makeActions()}
        onClose={onClose}
      />
    )
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Link Address' }))

    await waitFor(() =>
      expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('https://example.com/link')
    )
    expect(onClose).toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
  })
})
