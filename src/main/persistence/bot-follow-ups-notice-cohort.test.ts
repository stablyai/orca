import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeTestStores, createStore, testState, writeDataFile } from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const seen = () => createStore().getUI().botFollowUpsChangeNoticeSeen

describe('bot follow-ups change notice audience', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-bot-follow-ups-notice-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('never owes a new profile the notice, across restart', async () => {
    const store = createStore()
    expect(store.getUI().botFollowUpsChangeNoticeSeen).toBe(true)
    await store.flushAsync()
    await closeTestStores()
    expect(seen()).toBe(true)
  })

  it('keeps the notice due for a profile saved before the change, across restart', async () => {
    writeDataFile({
      schemaVersion: 1,
      repos: [],
      worktreeMeta: {},
      settings: { theme: 'dark' },
      ui: {},
      githubCache: { pr: {}, issue: {} },
      workspaceSession: {}
    })
    const store = createStore()
    expect(store.getUI().botFollowUpsChangeNoticeSeen).not.toBe(true)
    await store.flushAsync()
    await closeTestStores()
    expect(seen()).not.toBe(true)
  })
})
