// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { translate } from '@/i18n/i18n'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../shared/clipboard/clipboard-text'
import type { OpenFile } from '../../../store/slices/editor/types/open-file'
import { EditorFileTabContextMenu } from './EditorFileTabContextMenu'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))

vi.mock('sonner', () => ({
  toast: { error: toastError, success: vi.fn() }
}))

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

function makeFile(): OpenFile {
  return {
    id: 'file-1',
    filePath: '/repo/src/index.ts',
    relativePath: 'src/index.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    isDirty: false,
    mode: 'edit'
  }
}

function renderMenu(): void {
  render(
    <ContextMenu open>
      <ContextMenuTrigger>index.ts</ContextMenuTrigger>
      <EditorFileTabContextMenu
        file={makeFile()}
        unifiedTabId="unified-1"
        groupId="group-1"
        isPinned={false}
        isRenaming={false}
        hasTabsToRight={false}
        hasTabsToLeft={false}
        tabCount={1}
        canRename
        canShowMarkdownPreview={false}
        resolvedLanguage="typescript"
        repoConnectionId={null}
        skipMenuFocusRestoreRef={{ current: false }}
        onActivate={vi.fn()}
        onOpenRenameInput={vi.fn()}
        onTogglePin={vi.fn()}
        onClose={vi.fn()}
        onCloseOthers={vi.fn()}
        onCloseAll={vi.fn()}
        onCloseToRight={vi.fn()}
        onCloseToLeft={vi.fn()}
        onOpenMarkdownPreview={vi.fn()}
      />
    </ContextMenu>
  )
}

describe('EditorFileTabContextMenu clipboard copy', () => {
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

  it('toasts a failed Copy Path without an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    writeClipboardText.mockRejectedValue(new Error('xclip exited with 1'))
    renderMenu()

    fireEvent.click(
      screen.getByRole('menuitem', {
        name: translate('auto.components.tab.bar.EditorFileTabContextMenu.5b85754786', 'Copy Path')
      })
    )

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy the path.", { description: undefined })
    )
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('/repo/src/index.ts')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
  })

  it('explains an oversized Copy Relative Path failure through the IPC wrapper', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))
    renderMenu()

    fireEvent.click(
      screen.getByRole('menuitem', {
        name: translate(
          'auto.components.tab.bar.EditorFileTabContextMenu.52ce4f4605',
          'Copy Relative Path'
        )
      })
    )

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy the path.", {
        description: 'The text is too large to copy.'
      })
    )
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('src/index.ts')
  })

  it('copies both paths without a failure toast when the write succeeds', async () => {
    renderMenu()

    fireEvent.click(
      screen.getByRole('menuitem', {
        name: translate(
          'auto.components.tab.bar.EditorFileTabContextMenu.52ce4f4605',
          'Copy Relative Path'
        )
      })
    )

    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('src/index.ts'))
    expect(toastError).not.toHaveBeenCalled()
  })
})
