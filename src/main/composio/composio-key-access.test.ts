import { describe, expect, it, vi } from 'vitest'
import { ComposioApi } from './composio-api'
import { ComposioKeyAccess } from './composio-key-access'

describe('ComposioKeyAccess unreadable key handling', () => {
  it('returns unreadable state and null project without throwing when key storage cannot be decrypted', async () => {
    const access = new ComposioKeyAccess(
      {
        read: () => {
          throw new Error('keychain locked')
        },
        save: vi.fn(),
        clear: vi.fn()
      },
      (key) => new ComposioApi(key),
      vi.fn()
    )

    await expect(access.keyState()).resolves.toBe('unreadable')
    await expect(access.key()).resolves.toEqual({ key: 'unreadable', hint: null })
    await expect(access.project()).resolves.toBeNull()
  })

  it('returns ok state and 4-character hint when key is readable', async () => {
    const access = new ComposioKeyAccess(
      {
        read: () => 'ak_live_12345678',
        save: vi.fn(),
        clear: vi.fn()
      },
      (key) => new ComposioApi(key),
      vi.fn()
    )

    await expect(access.key()).resolves.toEqual({ key: 'ok', hint: '5678' })
    await expect(access.project()).resolves.toEqual(expect.any(String))
  })
})
