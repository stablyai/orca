// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { SeveredTerminalDaemonBanner } from './SeveredTerminalDaemonBanner'

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() }
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('shows only the restart failure reason, without the Electron IPC wrapper', async () => {
  const restartSeveredDaemon = vi
    .fn()
    .mockRejectedValue(
      new Error(
        "Error invoking remote method 'pty:management:restartSeveredDaemon': Error: daemon process already gone"
      )
    )
  Object.assign(window, {
    api: {
      platform: { get: () => ({ platform: 'linux' }) },
      pty: {
        management: {
          severedDaemon: async () => ({
            severed: { pid: 42, linuxStartTicks: '10', bootId: 'boot', liveSessionCount: 2 }
          }),
          restartSeveredDaemon
        }
      }
    }
  })

  render(<SeveredTerminalDaemonBanner />)
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
  })

  fireEvent.click(await screen.findByRole('button', { name: 'Restart terminal daemon' }))
  fireEvent.click(screen.getByRole('button', { name: 'Restart & end processes' }))

  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith('Restart failed.', {
      description: 'daemon process already gone'
    })
  )
})
