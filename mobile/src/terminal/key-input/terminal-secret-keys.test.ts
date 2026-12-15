import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../modules/orca-secret-keys/src', () => ({
  OrcaSecretKeys: {
    readSecret: async () => 'dummy-secret'
  }
}))
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('../../i18n/mobile-i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))

import { resolveCustomKeyInput } from './terminal-secret-keys'

describe('resolveCustomKeyInput', () => {
  it('keeps decrypted input marked secret when appending Enter', async () => {
    await expect(
      resolveCustomKeyInput(
        { id: 'b', label: 'sudo', bytes: '', enter: true, secret: true },
        'computer'
      )
    ).resolves.toEqual({ bytes: 'dummy-secret\r', secret: true })
  })
})
