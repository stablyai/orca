import { beforeEach, expect, it, vi } from 'vitest'
import { saveCustomKeys, removeCustomKey, readStoredCustomKeys } from './terminal-custom-keys'

const initialRows = '[{"id":"custom-1","label":"demo","bytes":"","enter":true,"secret":true}]'
const storage = vi.hoisted(() => ({
  rows: '',
  accept: false,
  encrypted: true
}))
beforeEach(() => {
  storage.rows = initialRows
  storage.accept = false
  storage.encrypted = true
})
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => storage.rows,
    setItem: async (_key: string, value: string) => {
      if (storage.accept) {
        storage.rows = value
      }
    }
  }
}))
vi.mock('./terminal-secret-store', () => ({
  OrcaSecretKeys: {
    deleteSecret: async () => {
      storage.encrypted = false
    }
  }
}))
vi.mock('react-native', () => ({}))
vi.mock('../../i18n/mobile-i18n', () => ({}))

it('keeps keys added after the settings snapshot was taken', async () => {
  storage.accept = true
  await saveCustomKeys([])
  expect((await readStoredCustomKeys()).map((key) => key.id)).toEqual(['custom-1'])
  expect(storage.encrypted).toBe(true)
})

it('preserves the encrypted secret when page storage silently refuses a removal', async () => {
  storage.accept = false
  await expect(removeCustomKey('custom-1')).rejects.toThrow()
  expect(storage.encrypted).toBe(true)
  storage.accept = true
  await removeCustomKey('custom-1')
  expect(storage.rows).toBe('[]')
  expect(storage.encrypted).toBe(false)
})
