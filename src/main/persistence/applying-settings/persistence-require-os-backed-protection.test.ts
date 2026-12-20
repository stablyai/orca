import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from '../persistence-test-harness'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  CredentialProtectionRefusedError,
  setRequireOsBackedCredentialProtectionResolver
} from '../../../shared/secure-storage/credential-protection-requirement'
import {
  _resetSecretStoreForTests,
  getSecretStore,
  hasSecretStore,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import { handleSettingsSet } from '../../ipc/settings/settings-set-handler'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

function writeProfileSettings(settings: Record<string, unknown>): void {
  const defaults = getDefaultPersistedState(testState.dir)
  const { requireOsBackedCredentialProtection: _setting, ...rest } = defaults.settings
  writeDataFile({ ...defaults, settings: { ...rest, ...settings } })
}

function malformedUpdate(value: unknown): Partial<GlobalSettings> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliberately malformed input for the sanitizer under test
  return { requireOsBackedCredentialProtection: value } as Partial<GlobalSettings>
}

describe('requireOsBackedCredentialProtection settings sanitization', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-require-os-backed-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('applies legitimate boolean updates in both directions', async () => {
    const store = await createStore()
    expect(store.getSettings().requireOsBackedCredentialProtection).toBe(false)

    store.updateSettings({ requireOsBackedCredentialProtection: true })
    expect(store.getSettings().requireOsBackedCredentialProtection).toBe(true)

    store.updateSettings({ requireOsBackedCredentialProtection: false })
    expect(store.getSettings().requireOsBackedCredentialProtection).toBe(false)
  })

  it('refuses a new OpenCode session cookie under the requirement without trusted sealing', async () => {
    const store = await createStore()
    store.updateSettings({ requireOsBackedCredentialProtection: true })
    const previous = hasSecretStore() ? getSecretStore() : null
    const sealingStore = (kind: 'host-key' | 'os-keychain') => ({
      isEncryptionAvailable: () => true,
      describeSealing: () =>
        kind === 'host-key' ? ({ kind, warning: 'host-held key' } as const) : ({ kind } as const),
      describeProtectionGap: () => null,
      encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
    })
    try {
      setSecretStore(sealingStore('host-key'))
      expect(() => store.updateSettings({ opencodeSessionCookie: 'synthetic-cookie' })).toThrow(
        CredentialProtectionRefusedError
      )
      expect(store.getSettings().opencodeSessionCookie).toBe('')
      // Clearing a cookie is not a save and stays allowed.
      store.updateSettings({ opencodeSessionCookie: '' })

      setSecretStore(sealingStore('os-keychain'))
      store.updateSettings({ opencodeSessionCookie: 'synthetic-cookie' })
      expect(store.getSettings().opencodeSessionCookie).toBe('synthetic-cookie')
    } finally {
      if (previous) {
        setSecretStore(previous)
      } else {
        _resetSecretStoreForTests()
      }
    }
  })

  it('surfaces a cookie replacement the flush could not seal instead of reporting durability', async () => {
    const store = await createStore()
    const previous = hasSecretStore() ? getSecretStore() : null
    try {
      setSecretStore({
        isEncryptionAvailable: () => false,
        encryptString: () => {
          throw new Error('unavailable')
        },
        decryptString: () => {
          throw new Error('unavailable')
        },
        describeProtectionGap: () => 'no OS keyring',
        describeSealing: () => ({ kind: 'none', reason: 'no OS keyring' })
      })
      await expect(
        store.updateSettingsAndFlush({ opencodeSessionCookie: 'synthetic-cookie' })
      ).rejects.toThrow('could not be saved because secret storage is unavailable')
      // The replacement now sits in memory; a Retry with the same value must still
      // report non-durability instead of treating memory equality as proof.
      await expect(
        store.updateSettingsAndFlush({ opencodeSessionCookie: 'synthetic-cookie' })
      ).rejects.toThrow('could not be saved because secret storage is unavailable')
    } finally {
      if (previous) {
        setSecretStore(previous)
      } else {
        _resetSecretStoreForTests()
      }
    }
  })

  it('lets Cancel restore the sealed cookie after the requirement is enabled mid-refusal', async () => {
    const store = await createStore()
    setRequireOsBackedCredentialProtectionResolver(
      () => store.getSettings().requireOsBackedCredentialProtection === true
    )
    const previous = hasSecretStore() ? getSecretStore() : null
    const sealingStore = (kind: 'none' | 'os-keychain') => ({
      isEncryptionAvailable: () => kind !== 'none',
      encryptString: (plaintext: string) => {
        if (kind === 'none') {
          throw new Error('unavailable')
        }
        return Buffer.from(plaintext, 'utf-8')
      },
      decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8'),
      describeProtectionGap: () => (kind === 'none' ? 'no OS keyring' : null),
      describeSealing: () =>
        kind === 'none' ? ({ kind, reason: 'no OS keyring' } as const) : ({ kind } as const)
    })
    const oldCookie = 'synthetic-old-cookie'
    const newCookie = 'synthetic-new-cookie'
    const persistedCookie = (): string =>
      Buffer.from(readPersistedState().settings.opencodeSessionCookie, 'base64').toString('utf-8')
    try {
      setSecretStore(sealingStore('os-keychain'))
      await handleSettingsSet(
        store,
        undefined,
        { sender: { id: 1 } },
        { opencodeSessionCookie: oldCookie }
      )
      expect(persistedCookie()).toBe(oldCookie)

      // A replacement attempted while sealing is unavailable stays pending in memory.
      setSecretStore(sealingStore('none'))
      await expect(
        handleSettingsSet(
          store,
          undefined,
          { sender: { id: 1 } },
          { opencodeSessionCookie: newCookie }
        )
      ).rejects.toThrow('could not be saved because secret storage is unavailable')
      expect(store.getSettings().opencodeSessionCookie).toBe(newCookie)

      // Enabling the requirement before Cancel must not trap the pending replacement:
      // restoring the already-sealed cookie is a discard, not a new credential save.
      await handleSettingsSet(
        store,
        undefined,
        { sender: { id: 1 } },
        { requireOsBackedCredentialProtection: true }
      )
      await handleSettingsSet(
        store,
        undefined,
        { sender: { id: 1 } },
        { opencodeSessionCookie: oldCookie }
      )
      expect(store.getSettings().opencodeSessionCookie).toBe(oldCookie)

      // The discarded replacement must not ride a later flush once sealing returns.
      setSecretStore(sealingStore('os-keychain'))
      store.updateSettings({ showTasksButton: true })
      await store.flushPendingOrThrowAsync()
      expect(persistedCookie()).toBe(oldCookie)
    } finally {
      _resetRequireOsBackedCredentialProtectionForTests()
      if (previous) {
        setSecretStore(previous)
      } else {
        _resetSecretStoreForTests()
      }
    }
  })

  it('refuses a cookie in the settings handler without freezing later profile persistence', async () => {
    const store = await createStore()
    store.updateSettings({ requireOsBackedCredentialProtection: true })
    await store.flushPendingOrThrowAsync()
    const previous = hasSecretStore() ? getSecretStore() : null
    try {
      setSecretStore({
        isEncryptionAvailable: () => true,
        encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
        decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8'),
        describeProtectionGap: () => null,
        describeSealing: () => ({ kind: 'host-key', warning: 'host-held key' }) as const
      })
      await expect(
        handleSettingsSet(
          store,
          undefined,
          { sender: { id: 1 } },
          {
            opencodeSessionCookie: 'synthetic-cookie'
          }
        )
      ).rejects.toThrow(CredentialProtectionRefusedError)
      expect(store.getSettings().opencodeSessionCookie).toBe('')

      // The refusal must not freeze persistence: a later unrelated save still lands.
      store.updateSettings({ showTasksButton: true })
      await store.flushPendingOrThrowAsync()
      expect(readPersistedState().settings.showTasksButton).toBe(true)
    } finally {
      if (previous) {
        setSecretStore(previous)
      } else {
        _resetSecretStoreForTests()
      }
    }
  })

  it('refuses a cookie flipped to untrusted while waiting for admission without freezing later saves', async () => {
    const store = await createStore()
    store.updateSettings({ requireOsBackedCredentialProtection: true })
    await store.flushPendingOrThrowAsync()
    const previous = hasSecretStore() ? getSecretStore() : null
    const sealingStore = (kind: 'host-key' | 'os-keychain') => ({
      isEncryptionAvailable: () => true,
      describeSealing: () =>
        kind === 'host-key' ? ({ kind, warning: 'host-held key' } as const) : ({ kind } as const),
      describeProtectionGap: () => null,
      encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
      decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
    })
    try {
      setSecretStore(sealingStore('os-keychain'))
      // The handler pre-check passes synchronously; this flush holds the cookie
      // save behind admission so its mutation-time guard runs after the flip.
      const blocker = store.updateSettingsAndFlush({ theme: 'dark' })
      const save = handleSettingsSet(
        store,
        undefined,
        { sender: { id: 1 } },
        { opencodeSessionCookie: 'synthetic-cookie' }
      )
      const assertion = expect(save).rejects.toThrow(CredentialProtectionRefusedError)
      setSecretStore(sealingStore('host-key'))
      await assertion
      await blocker
      expect(store.getSettings().opencodeSessionCookie).toBe('')

      store.updateSettings({ showTasksButton: true })
      await store.flushPendingOrThrowAsync()
      expect(readPersistedState().settings.showTasksButton).toBe(true)
      expect(readPersistedState().settings.opencodeSessionCookie).toBe('')
    } finally {
      if (previous) {
        setSecretStore(previous)
      } else {
        _resetSecretStoreForTests()
      }
    }
  })

  it('never lets malformed input silently disable an effective requirement', async () => {
    const store = await createStore()
    store.updateSettings({ requireOsBackedCredentialProtection: true })
    await store.flushPendingOrThrowAsync()

    for (const malformed of ['yes', 'true', 1, 0, null, {}, []]) {
      store.updateSettings(malformedUpdate(malformed))
      expect(
        store.getSettings().requireOsBackedCredentialProtection,
        `malformed ${JSON.stringify(malformed)}`
      ).toBe(true)
    }

    await store.flushPendingOrThrowAsync()
    expect(readPersistedState().settings.requireOsBackedCredentialProtection).toBe(true)
  })

  it('never lets malformed input silently enable the requirement either', async () => {
    const store = await createStore()
    store.updateSettings(malformedUpdate('yes'))
    expect(store.getSettings().requireOsBackedCredentialProtection).toBe(false)
  })

  it('loads a saved true explicitly and any malformed saved value as false', async () => {
    writeProfileSettings({ requireOsBackedCredentialProtection: true })
    const enabled = await createStore()
    expect(enabled.getSettings().requireOsBackedCredentialProtection).toBe(true)
    await closeTestStores()

    writeProfileSettings({ requireOsBackedCredentialProtection: 'yes' })
    const malformed = await createStore()
    expect(malformed.getSettings().requireOsBackedCredentialProtection).toBe(false)
  })
})
