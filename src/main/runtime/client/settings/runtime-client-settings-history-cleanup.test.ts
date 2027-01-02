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
} from '../../../persistence/persistence-test-harness'
import { RuntimeClientSettingsController } from './runtime-client-settings'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn().mockResolvedValue(undefined) })
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-history-cleanup-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it.each([
  { deleteOrcaChatsWithWorkspace: false },
  { deleteAgentTranscriptsWithWorkspace: false },
  { deleteChatHistoryWithWorkspace: false }
])('saves and publishes history cleanup off once settings.update replies (%o)', async (update) => {
  writeDataFile({
    schemaVersion: 1,
    repos: [],
    worktreeMeta: {},
    settings: {
      deleteOrcaChatsWithWorkspace: true,
      deleteAgentTranscriptsWithWorkspace: true,
      deleteChatHistoryWithWorkspace: true
    },
    ui: {},
    githubCache: { pr: {}, issue: {} },
    workspaceSession: {}
  })
  const store = createStore()
  await store.flushPendingOrThrowAsync()

  const notified: Record<string, unknown> = {}
  store.onSettingsChanged((changed) => Object.assign(notified, changed))

  await new RuntimeClientSettingsController(store).update(update)

  expect(readPersistedState().settings.deleteChatHistoryWithWorkspace).toBe(false)
  // The cleanup scheduler only hears the split switches, so a combined toggle must publish them.
  const legacy = 'deleteChatHistoryWithWorkspace' in update
  expect(notified).toMatchObject({
    deleteChatHistoryWithWorkspace: false,
    ...(legacy
      ? { deleteOrcaChatsWithWorkspace: false, deleteAgentTranscriptsWithWorkspace: false }
      : update)
  })
})

it('stops cleanup at once when Off arrives behind an earlier durable write', async () => {
  const store = createStore()
  await store.flushPendingOrThrowAsync()
  store.updateSettings({ deleteOrcaChatsWithWorkspace: true })
  const controller = new RuntimeClientSettingsController(store)

  const earlier = store.updateSettingsAndFlush({ deleteAgentTranscriptsWithWorkspace: true })
  const off = controller.update({ deleteOrcaChatsWithWorkspace: false })
  // Sweeps read live settings, so Off must hold before the queued write drains.
  expect(store.getSettings().deleteOrcaChatsWithWorkspace).toBe(false)
  const on = controller.update({ deleteOrcaChatsWithWorkspace: true })
  await Promise.all([earlier, off, on])

  expect(store.getSettings().deleteOrcaChatsWithWorkspace).toBe(true)
  expect(readPersistedState().settings.deleteOrcaChatsWithWorkspace).toBe(true)
})

it('reports an applied Off as unsaved until a save lands; an empty update retries the save', async () => {
  const store = createStore()
  await store.flushPendingOrThrowAsync()
  const controller = new RuntimeClientSettingsController(store)
  let failSave: (error: Error) => void = () => {}
  const flush = vi
    .spyOn(store, 'flushPendingOrThrowAsync')
    .mockImplementationOnce(() => new Promise((_resolve, reject) => (failSave = reject)))

  const off = controller.update({ deleteOrcaChatsWithWorkspace: false })
  // A phone reopened while the save is pending must not read a settled Off.
  expect(controller.get().historyCleanupUnsaved).toBe(true)
  await vi.waitFor(() => expect(flush).toHaveBeenCalled())
  failSave(new Error('disk full'))
  // The host already applied Off, so every client gets it back flagged rather than an error.
  await expect(off).resolves.toMatchObject({
    settings: { deleteOrcaChatsWithWorkspace: false, historyCleanupUnsaved: true }
  })
  expect(controller.get()).toMatchObject({
    deleteOrcaChatsWithWorkspace: false,
    historyCleanupUnsaved: true
  })

  // An unrelated update neither waits for nor fails on the pending save.
  flush.mockClear().mockRejectedValueOnce(new Error('disk full'))
  await controller.update({ nestWorkspaces: true })
  expect(flush).not.toHaveBeenCalled()
  expect(controller.get().historyCleanupUnsaved).toBe(true)

  // Retry names no value, so it cannot overwrite a later choice made elsewhere.
  flush.mockRestore()
  await controller.update({})
  expect(controller.get().historyCleanupUnsaved).toBeUndefined()
  expect(readPersistedState().settings.deleteOrcaChatsWithWorkspace).toBe(false)
})
