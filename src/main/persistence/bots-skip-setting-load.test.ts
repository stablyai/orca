import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// Skip on the first-bot card used to save its own flag, which hid the sidebar's Bots section while
// Settings › Bots › Enable bots stayed on, with no switch left to bring it back.
beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-bots-skip-'))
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

it.each([{ botsEnabled: true }, {}])(
  'brings bots back for a profile stuck on the old skip flag with Enable bots on (%o)',
  async (enabled) => {
    writeDataFile(profile({ ...enabled, botsOnboardingCardHidden: true }))
    const store = createStore()
    expect(store.getSettings().botsEnabled).not.toBe(false)
    expect(store.getSettings()).not.toHaveProperty('botsOnboardingCardHidden')
    await store.flushAsync()
    await closeTestStores()

    expect(readPersistedState().settings).not.toHaveProperty('botsOnboardingCardHidden')
    expect(createStore().getSettings().botsEnabled).not.toBe(false)
  }
)

it('keeps bots off when Enable bots was turned off, and on again once it is turned back on', async () => {
  writeDataFile(profile({ botsEnabled: false, botsOnboardingCardHidden: true }))
  const store = createStore()
  expect(store.getSettings().botsEnabled).toBe(false)
  store.updateSettings({ botsEnabled: true })
  await store.flushAsync()
  await closeTestStores()

  expect(createStore().getSettings().botsEnabled).toBe(true)
})
