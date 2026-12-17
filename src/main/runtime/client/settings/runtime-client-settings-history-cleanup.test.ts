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
])('has history cleanup off on disk once settings.update replies (%o)', async (update) => {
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

  await new RuntimeClientSettingsController(store).update(update)

  expect(readPersistedState().settings.deleteChatHistoryWithWorkspace).toBe(false)
})
