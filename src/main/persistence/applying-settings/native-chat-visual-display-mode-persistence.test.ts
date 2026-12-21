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
import { sanitizeRendererSettingsUpdate } from '../../ipc/settings/renderer-settings-update'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

describe('nativeChatVisualDisplayMode persistence and migration', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-visual-display-mode-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('defaults fresh profiles to inline and enabled legacy flag', async () => {
    const store = await createStore()
    expect(store.getSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'inline',
      nativeChatInlineVisuals: true
    })
  })

  it('migrates legacy nativeChatInlineVisuals: false to off on load', async () => {
    const defaults = getDefaultPersistedState(testState.dir)
    const { nativeChatVisualDisplayMode: _drop, ...rest } = defaults.settings
    writeDataFile({
      ...defaults,
      settings: { ...rest, nativeChatInlineVisuals: false }
    })

    const store = await createStore()
    expect(store.getSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'off',
      nativeChatInlineVisuals: false
    })
  })

  it('reconciles downgrade boolean false with non-off mode on load', async () => {
    const defaults = getDefaultPersistedState(testState.dir)
    writeDataFile({
      ...defaults,
      settings: {
        ...defaults.settings,
        nativeChatVisualDisplayMode: 'browser-tab',
        nativeChatInlineVisuals: false
      }
    })

    const store = await createStore()
    expect(store.getSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'off',
      nativeChatInlineVisuals: false
    })
  })

  it('reconciles downgrade boolean true with off mode on load', async () => {
    const defaults = getDefaultPersistedState(testState.dir)
    writeDataFile({
      ...defaults,
      settings: {
        ...defaults.settings,
        nativeChatVisualDisplayMode: 'off',
        nativeChatInlineVisuals: true
      }
    })

    const store = await createStore()
    expect(store.getSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'inline',
      nativeChatInlineVisuals: true
    })
  })

  it('preserves non-conflicting mode when nativeChatInlineVisuals is omitted on load', async () => {
    const defaults = getDefaultPersistedState(testState.dir)
    const { nativeChatInlineVisuals: _drop, ...rest } = defaults.settings
    writeDataFile({
      ...defaults,
      settings: {
        ...rest,
        nativeChatVisualDisplayMode: 'system-browser'
      }
    })

    const store = await createStore()
    expect(store.getSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'system-browser',
      nativeChatInlineVisuals: true
    })
  })

  it('synchronizes nativeChatVisualDisplayMode and nativeChatInlineVisuals across updates', async () => {
    const store = await createStore()

    store.updateSettings({ nativeChatVisualDisplayMode: 'browser-tab' })
    expect(store.getSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'browser-tab',
      nativeChatInlineVisuals: true
    })

    // Legacy true update preserves non-off display mode.
    store.updateSettings({ nativeChatInlineVisuals: true })
    expect(store.getSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'browser-tab',
      nativeChatInlineVisuals: true
    })

    store.updateSettings({ nativeChatVisualDisplayMode: 'off' })
    expect(store.getSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'off',
      nativeChatInlineVisuals: false
    })

    store.updateSettings({ nativeChatInlineVisuals: true })
    expect(store.getSettings()).toMatchObject({
      nativeChatVisualDisplayMode: 'inline',
      nativeChatInlineVisuals: true
    })

    store.updateSettings({ nativeChatVisualDisplayMode: 'system-browser' })
    await store.flushPendingOrThrowAsync()
    expect(readPersistedState().settings).toMatchObject({
      nativeChatVisualDisplayMode: 'system-browser',
      nativeChatInlineVisuals: true
    })
  })

  it('normalizes invalid nativeChatVisualDisplayMode in renderer IPC sanitization', () => {
    const bogusUpdate: Partial<ReturnType<typeof getDefaultPersistedState>['settings']> = {}
    Object.assign(bogusUpdate, { nativeChatVisualDisplayMode: 'bogus' })
    expect(sanitizeRendererSettingsUpdate(bogusUpdate)).toEqual({
      nativeChatVisualDisplayMode: 'inline'
    })
  })
})
