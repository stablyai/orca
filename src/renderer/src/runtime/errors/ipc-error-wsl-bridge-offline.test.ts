import { describe, expect, it } from 'vitest'
import { wslBridgeOfflineMessage } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { unwrapIpcErrorMessage } from './ipc-error'

describe("main's offline-bridge refusal in the window", () => {
  it('shows the locale copy, not main’s English contract text', () => {
    const message = `Error invoking remote method 'pty:spawn': Error: ${wslBridgeOfflineMessage('Ubuntu')}`
    expect(unwrapIpcErrorMessage(message)).toBe(
      'Projects in Ubuntu opened from Windows are offline. Move them to the Ubuntu host, or remove them from Quibo.'
    )
  })
})
