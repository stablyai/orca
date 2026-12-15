import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { closeTestStores, createStore, testState, writeDataFile } from '../persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

it('keeps the sidebar size independent of chat and editor sizes across a profile restart', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-sidebar-font-'))
  try {
    const oldProfile = getDefaultPersistedState(testState.dir)
    delete oldProfile.settings.leftSidebarFontSize
    writeDataFile(oldProfile)
    const store = createStore()
    expect(store.getSettings().leftSidebarFontSize).toBe(13)

    store.updateSettings({ nativeChatAppearance: { fontSize: 17 }, editorFontSize: 16 })
    store.updateSettings({ leftSidebarFontSize: 18 })
    expect(store.getSettings().nativeChatAppearance?.fontSize).toBe(17)
    store.updateSettings({ nativeChatAppearance: { fontSize: 15 } })
    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    expect(createStore().getSettings()).toMatchObject({
      leftSidebarFontSize: 18,
      nativeChatAppearance: { fontSize: 15 },
      editorFontSize: 16
    })
  } finally {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  }
})
