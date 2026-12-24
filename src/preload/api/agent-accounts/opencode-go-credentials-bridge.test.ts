import { beforeEach, describe, expect, it, vi } from 'vitest'

const invokeMock = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  ipcRenderer: { invoke: invokeMock }
}))

import { opencodeGoCredentialsApi } from './opencode-go-credentials-bridge'
import { isCredentialProtectionRefusal } from '../../../shared/secure-storage/credential-protection-requirement'

describe('opencodeGoCredentialsApi refusal unwrapping', () => {
  beforeEach(() => {
    invokeMock.mockReset()
  })

  it('restores the refusal prefix Electron wrapping hides, so Retry/Cancel detection works', async () => {
    invokeMock.mockRejectedValue(
      new Error(
        "Error invoking remote method 'opencodeGoCredentials:saveApiKey': Error: Cannot save credential: OS-backed protection is required but unavailable (no OS keyring). Your existing credential was left unchanged."
      )
    )
    const error = await opencodeGoCredentialsApi.saveApiKey('fixture-key').catch((e: unknown) => e)
    expect(isCredentialProtectionRefusal(error)).toBe(true)
    expect(error).toBeInstanceOf(Error)
    expect(
      error instanceof Error &&
        error.message.startsWith('Cannot save credential: OS-backed protection is required')
    ).toBe(true)
  })

  it('passes unrelated failures through and returns status shapes untouched', async () => {
    invokeMock.mockRejectedValue(new Error('network down'))
    await expect(opencodeGoCredentialsApi.saveApiKey('fixture-key')).rejects.toThrow('network down')

    invokeMock.mockResolvedValue({
      apiKeyConfigured: true,
      apiKeyProtection: 'sealed',
      apiKeyOsSealed: true
    })
    await expect(opencodeGoCredentialsApi.getStatus()).resolves.toEqual({
      apiKeyConfigured: true,
      apiKeyProtection: 'sealed',
      apiKeyOsSealed: true
    })
  })
})
