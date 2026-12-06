import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeTestStores, createStore, testState, writeDataFile } from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const legacyProfile = (settings: Record<string, unknown>) => ({
  schemaVersion: 1,
  repos: [],
  worktreeMeta: {},
  settings,
  ui: {},
  githubCache: { pr: {}, issue: {} },
  workspaceSession: {}
})

describe('composer details default', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-composer-details-default-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('starts on for new and existing profiles and keeps a saved opt-out', async () => {
    const fresh = createStore()
    expect(fresh.getSettings().nativeChatComposerDetails).toBe(true)
    await fresh.flushAsync()
    await closeTestStores()
    expect(createStore().getSettings().nativeChatComposerDetails).toBe(true)
    await closeTestStores()

    writeDataFile(legacyProfile({ theme: 'dark' }))
    expect(createStore().getSettings().nativeChatComposerDetails).toBe(true)
    await closeTestStores()

    writeDataFile(legacyProfile({ nativeChatComposerDetails: false }))
    expect(createStore().getSettings().nativeChatComposerDetails).toBe(false)
  })
})
