// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { RepoScanFailure } from '../../../repo/toolchain/repo-scan-failure'
import { RepoScanUnavailableBadge } from './RepoScanUnavailableBadge'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))

vi.mock('sonner', () => ({
  toast: { error: toastError, success: vi.fn() }
}))

const repo: Repo = {
  id: 'repo-1',
  path: '/home/me/proj',
  displayName: 'proj',
  badgeColor: '#000',
  addedAt: 1
}

const failure: RepoScanFailure = {
  kind: 'unknown',
  reason: 'worktree list failed',
  executionHostId: 'local',
  isLocalMac: false
}

const diagnosticText = 'Repository: proj\nExecution host: local\nFailure: worktree list failed'

async function openDetailsAndCopy(): Promise<void> {
  const trigger = screen.getByRole('button', { name: /Retry scan/ })
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
  await act(async () => {
    trigger.focus()
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }))
  fireEvent.click(screen.getByRole('button', { name: 'Copy details' }))
}

describe('RepoScanUnavailableBadge clipboard copy', () => {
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

  it('toasts a failed diagnostic copy without an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    writeClipboardText.mockRejectedValue(new Error('xclip exited with 1'))
    render(<RepoScanUnavailableBadge repo={repo} failure={failure} />)

    await openDetailsAndCopy()

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
    )
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(diagnosticText)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
  })

  it('only shows copied feedback after the diagnostic write succeeds', async () => {
    render(<RepoScanUnavailableBadge repo={repo} failure={failure} />)

    await openDetailsAndCopy()

    await waitFor(() => expect(screen.getByText(/Copied/)).toBeTruthy())
    expect(toastError).not.toHaveBeenCalled()
  })
})
