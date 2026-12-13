// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'

import { SshUnrestoredPortRow } from './ssh-unrestored-port-row'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SshUnrestoredPortRow', () => {
  it('shows why a saved forward could not be removed without Electron’s IPC wrapper', async () => {
    vi.stubGlobal('api', {
      ssh: {
        removeSavedPortForward: vi
          .fn()
          .mockRejectedValue(
            new Error(
              "Error invoking remote method 'ssh:removeSavedPortForward': Error: Host is not connected"
            )
          )
      }
    })

    vi.spyOn(toast, 'error').mockReturnValue('toast-id')

    const view = render(
      <SshUnrestoredPortRow
        targetId="target-1"
        forward={{ localPort: 3000, remoteHost: 'localhost', remotePort: 3000, label: 'web' }}
      />
    )

    fireEvent.click(view.getByRole('button', { name: 'Remove' }))

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Host is not connected'))
  })
})
