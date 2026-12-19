// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SshPortForwardDialog } from './ssh-port-forward-dialog'
import { addPortForward } from './port-forward-owner'
import type * as PortForwardOwnerModule from './port-forward-owner'

vi.mock('./port-forward-owner', async (importOriginal) => ({
  ...(await importOriginal<typeof PortForwardOwnerModule>()),
  addPortForward: vi.fn()
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('SshPortForwardDialog', () => {
  it('shows only the reason when adding a forward fails behind Electron’s IPC wrapper', async () => {
    vi.mocked(addPortForward).mockRejectedValue(
      new Error(
        `Error invoking remote method 'ssh:addPortForward': Error: SSH connection "target-1" not found`
      )
    )

    const view = render(
      <SshPortForwardDialog
        state={{
          mode: 'add',
          owner: { kind: 'ssh', targetId: 'target-1' },
          defaults: { remotePort: 3000 }
        }}
        onClose={() => {}}
      />
    )

    fireEvent.click(view.getByRole('button', { name: 'Forward' }))

    await waitFor(() => expect(view.getByText('SSH connection "target-1" not found')).toBeTruthy())
    expect(view.queryByText(/Error invoking remote method/)).toBeNull()
  })
})
