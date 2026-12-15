// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../shared/clipboard/clipboard-text'
import type { WorkspacePort } from '../../../../../shared/workspace/ports/workspace-ports'
import { TooltipProvider } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { addressForPort } from '@/lib/workspace-ports/workspace-port-urls'
import { PortRow } from './ports-status-popover-rows'

const { toastError, toastSuccess } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: toastError, success: toastSuccess }
}))

vi.mock('@/runtime/rpc/targets/use-worktree-runtime-target', () => ({
  useWorktreeRuntimeTarget: () => null
}))

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

const port: WorkspacePort = {
  id: 'port-1',
  kind: 'workspace',
  bindHost: '127.0.0.1',
  connectHost: '127.0.0.1',
  port: 3000,
  protocol: 'http',
  owner: {
    worktreeId: 'worktree-1',
    repoId: 'repo-1',
    displayName: 'main',
    path: '/repo',
    confidence: 'cwd'
  }
}

const copyLabel = (): string =>
  translate('auto.components.status.bar.ports.status.popover.rows.536d48a5dc', 'Copy {{value0}}', {
    value0: addressForPort(port)
  })

const copiedMessage = (): string =>
  translate(
    'auto.components.status.bar.ports.status.popover.rows.480d8f2347',
    'Copied {{value0}}',
    { value0: addressForPort(port) }
  )

function renderRow(): void {
  render(
    <TooltipProvider>
      <PortRow port={port} activeWorktreeId={null} />
    </TooltipProvider>
  )
}

describe('PortRow clipboard copy', () => {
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

  it('toasts a failed address copy without an unhandled rejection or false success', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    writeClipboardText.mockRejectedValue(new Error('xclip exited with 1'))
    renderRow()

    fireEvent.click(screen.getByRole('button', { name: copyLabel() }))

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
    )
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(addressForPort(port))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
  })

  it('explains a too-large address copy through the IPC wrapper', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))
    renderRow()

    fireEvent.click(screen.getByRole('button', { name: copyLabel() }))

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", {
        description: 'The text is too large to copy.'
      })
    )
  })

  it('shows the copied toast only after the write succeeds', async () => {
    renderRow()

    fireEvent.click(screen.getByRole('button', { name: copyLabel() }))

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(copiedMessage()))
    expect(toastError).not.toHaveBeenCalled()
  })
})
