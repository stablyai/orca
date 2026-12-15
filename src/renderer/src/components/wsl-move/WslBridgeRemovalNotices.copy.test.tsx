// @vitest-environment happy-dom
// The WSL 1 removal notice's Copy command confirms only after the clipboard write resolves,
// and a rejected write shows a failure toast instead of going unhandled.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../shared/clipboard/clipboard-text'
import { WslBridgeRemovalNoticeCard } from './WslBridgeRemovalNotices'
import type { WslBridgeRemovalNotice } from './wsl-bridge-removal-notice-eligibility'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))
vi.mock('@/store', async () => {
  const state = { repos: [], folderWorkspaces: [], settings: {}, updateSettings: () => {} }
  return { useAppStore: (await import('zustand')).create(() => state) }
})
vi.mock('./wsl-bridge-distro-registry', () => ({ refreshWslBridgeDistroRegistry: () => {} }))
vi.mock('./wsl-bridge-move-distro', () => ({ moveWslBridgeDistro: async () => {} }))

const writeClipboardText = vi.fn<(text: string) => Promise<void>>()
const notice: WslBridgeRemovalNotice = {
  distro: 'Ubuntu',
  key: 'distro:ubuntu:wsl1',
  projects: 1,
  cohort: 'wsl1'
}

async function copy(): Promise<void> {
  vi.stubGlobal('api', { ...window.api, ui: { writeClipboardText } })
  render(<WslBridgeRemovalNoticeCard notice={notice} />)
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }))
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('WSL 1 removal notice copy', () => {
  it('confirms the copy only after the write resolves', async () => {
    writeClipboardText.mockResolvedValue()
    await copy()
    expect(writeClipboardText).toHaveBeenCalledWith('wsl --set-version Ubuntu 2')
    expect(toast.success).toHaveBeenCalledWith('Command copied')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('reports a failed copy with the too-large reason', async () => {
    writeClipboardText.mockRejectedValue(
      new Error(
        `Error invoking remote method 'clipboard:writeText': Error: ${CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR}`
      )
    )
    await copy()
    expect(toast.error).toHaveBeenCalledWith("Couldn't copy", {
      description: 'The text is too large to copy.'
    })
    expect(toast.success).not.toHaveBeenCalled()
  })
})
