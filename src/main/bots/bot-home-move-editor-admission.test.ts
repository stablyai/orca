import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import {
  acquireBotHomeEditorMoveHold,
  retireBotHomeEditorPaths,
  assertBotHomeEditorAdmission
} from './bot-home-move-editor-guard'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-editor-move-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})
it('refuses an editor open queued during move admission and accepts it after rollback', async () => {
  const store = createStore()
  const command = {
    type: 'openEditorTab' as const,
    workspace: 'folder:editor-race',
    contentType: 'editor' as const,
    file: { filePath: '/before/MEMORY.md', relativePath: 'MEMORY.md', language: 'markdown' }
  }
  const release = acquireBotHomeEditorMoveHold(command.workspace)
  try {
    expect(await store.applyLayoutCommand(command)).toMatchObject({
      ok: false,
      code: 'invalid_params'
    })
  } finally {
    release()
  }
  expect(await store.applyLayoutCommand(command)).toMatchObject({ ok: true })
})
it('refuses stale snapshots during the move and accepts unrelated workspace files', () => {
  const store = createStore()
  const session = structuredClone(store.getWorkspaceSession())
  session.openFilesByWorktree = {
    'folder:late-editor': [
      {
        worktreeId: 'folder:late-editor',
        filePath: '/before-late/MEMORY.md',
        relativePath: 'MEMORY.md',
        language: 'markdown'
      }
    ]
  }
  const release = acquireBotHomeEditorMoveHold('folder:late-editor')
  try {
    expect(() => store.setWorkspaceSession(session)).toThrow('Reopen its files')
    expect(() => store.stageWorkspaceSessionBeforeUnload(session)).toThrow('Reopen its files')
    expect(() =>
      store.patchWorkspaceSession({ openFilesByWorktree: session.openFilesByWorktree })
    ).toThrow('Reopen its files')
    session.openFilesByWorktree = {
      'folder:other-home': session.openFilesByWorktree!['folder:late-editor']!.map((file) => ({
        ...file,
        worktreeId: 'folder:other-home'
      }))
    }
    expect(() => store.setWorkspaceSession(session)).not.toThrow()
  } finally {
    release()
  }
})

it('rejects stale moved paths after release and permits moving back or other homes', () => {
  const key = 'folder:moved-editor'
  retireBotHomeEditorPaths(key, ['/before-editor', '/after-editor'], '/after-editor')
  expect(() => assertBotHomeEditorAdmission(key, '/before-editor/file.md')).toThrow(
    'Reopen its files'
  )
  expect(() => assertBotHomeEditorAdmission(key, '/after-editor/file.md')).not.toThrow()
  expect(() => assertBotHomeEditorAdmission(key, '/another-bot/file.md')).not.toThrow()
  retireBotHomeEditorPaths(key, ['/before-editor', '/after-editor'], '/before-editor')
  expect(() => assertBotHomeEditorAdmission(key, '/before-editor/file.md')).not.toThrow()
})
