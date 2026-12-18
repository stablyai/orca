import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../../shared/orca-profiles/constants'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { handleSettingsSet } from './settings-set-handler'

vi.mock('electron', () => ({ nativeTheme: {} }))
vi.mock('./settings-update-side-effects', () => ({
  applySettingsUpdateSideEffects: async () => {}
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'whisper-file-settings-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})
const event = { sender: { id: 7 } }

it('keeps the picked Whisper file when a renderer settings write names another', async () => {
  const store = createStore()
  const voice = {
    ...getDefaultVoiceSettings(),
    whisperModelFile: '/Models/ggml-turbo.bin',
    whisperModelFileLanguages: ['en', 'ko']
  }
  store.updateSettings({ voice })
  await handleSettingsSet(store, undefined, event, {
    voice: {
      ...voice,
      enabled: true,
      sttModel: 'whisper-file',
      whisperModelFile: '/tmp/unchecked.bin',
      whisperModelFileLanguages: ['de']
    }
  })
  expect(store.getSettings().voice).toMatchObject({
    enabled: true,
    sttModel: 'whisper-file',
    whisperModelFile: '/Models/ggml-turbo.bin',
    whisperModelFileLanguages: ['en', 'ko']
  })
})

it('sets no Whisper file from a renderer settings write when none was picked', async () => {
  const store = createStore()
  await handleSettingsSet(store, undefined, event, {
    voice: { ...getDefaultVoiceSettings(), whisperModelFile: '/tmp/unchecked.bin' }
  })
  expect(store.getSettings().voice?.whisperModelFile).toBeUndefined()
  expect(store.getSettings().voice?.whisperModelFileLanguages).toBeUndefined()
})
