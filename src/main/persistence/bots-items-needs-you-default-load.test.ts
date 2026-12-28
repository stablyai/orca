import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeTestStores, createStore, testState, writeDataFile } from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-items-default-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

const profile = (settings: Record<string, unknown>) => ({
  schemaVersion: 1,
  repos: [],
  worktreeMeta: {},
  settings,
  ui: {},
  githubCache: { pr: {}, issue: {} },
  workspaceSession: {}
})

it('opens old profiles on Needs you and remembers an explicit choice to show all items', async () => {
  writeDataFile(profile({}))
  const store = createStore()
  expect(store.getSettings().botItemsNeedsYouOnly).toBe(true)
  store.updateSettings({ botItemsNeedsYouOnly: false })
  await store.flushAsync()
  await closeTestStores()
  expect(createStore().getSettings().botItemsNeedsYouOnly).toBe(false)
})
