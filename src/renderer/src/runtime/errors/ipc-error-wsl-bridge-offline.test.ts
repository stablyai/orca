import { describe, expect, it, vi } from 'vitest'
import { wslBridgeOfflineMessage } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { unwrapIpcErrorMessage } from './ipc-error'

describe("main's offline-bridge refusal in the window", () => {
  it('shows the locale copy, not main’s English text', () => {
    const t = vi.fn(
      (key: string, _fallback: string, values?: Record<string, unknown>) =>
        `${key}:${String(values?.distro)}`
    )
    const message = `Error invoking remote method 'pty:spawn': Error: ${wslBridgeOfflineMessage('Ubuntu')}`
    expect(unwrapIpcErrorMessage(message, t as never)).toBe('wslMove.offline.refusal:Ubuntu')
  })
})
