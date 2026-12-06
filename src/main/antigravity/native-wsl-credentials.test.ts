import { expect, it, vi } from 'vitest'
import { writeAntigravitySelectionCredential } from './native-account-selection-commit'
import type { StoredAntigravityAccount } from './native-account-store'
import { createAntigravityWslCredentialBackend } from './native-wsl-credentials'

it('publishes a WSL switch when the readback fails after the guest replaced the credential', async () => {
  const selected: StoredAntigravityAccount = {
    id: 'work',
    email: 'work@example.com',
    subject: null,
    authMethod: 'oauth-personal',
    createdAt: 0,
    updatedAt: 0,
    credentials: JSON.stringify({
      auth_method: 'oauth-personal',
      token: { access_token: 'access-token', refresh_token: 'refresh-token' }
    })
  }
  let checks = 0
  // The distro is running for the guest write and has stopped by the readback.
  const backend = createAntigravityWslCredentialBackend('Ubuntu', {
    runningState: async () => (++checks === 1 ? 'running' : 'stopped'),
    run: async () => ({ code: 0, stdout: '', timedOut: false })
  })
  const wrote = vi.fn()

  const error = await writeAntigravitySelectionCredential(backend, selected, null, wrote).catch(
    (caught: unknown) => caught
  )

  expect(error).toMatchObject({ published: true })
  expect(wrote).toHaveBeenCalledOnce()
})
