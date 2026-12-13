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

it('holds and retires bot files opened under a parent workspace key', () => {
  const release = acquireBotHomeEditorMoveHold('folder:cross-editor', [
    '/cross-before',
    '/cross-after'
  ])
  try {
    expect(() => assertBotHomeEditorAdmission('folder:parent', '/cross-before/file.md')).toThrow(
      'Reopen its files'
    )
    expect(() => assertBotHomeEditorAdmission('folder:cross-editor', '/outside/file.md')).toThrow(
      'Reopen its files'
    )
    expect(() =>
      assertBotHomeEditorAdmission('folder:parent', '/cross-before-sibling/file.md')
    ).not.toThrow()
  } finally {
    release()
  }
  retireBotHomeEditorPaths('folder:cross-editor', ['/cross-before', '/cross-after'], '/cross-after')
  expect(() => assertBotHomeEditorAdmission('folder:parent', '/cross-before/file.md')).toThrow(
    'Reopen its files'
  )
})

it.each(['same', 'cross'])(
  'guards a valid %s-partition editor migration until the home returns',
  async (partition) => {
    const store = createStore()
    const home = `/restore-${partition}`
    const target = `${home}-after`
    const command = {
      type: 'moveTabToWorkspace' as const,
      workspace: 'folder:restore-parent',
      toWorkspace: 'folder:restore-bot',
      tabs: [{ tabId: 'source-tab', newTabId: 'restored-tab', newEntityId: `${home}/file.md` }],
      groupId: 'restore-group',
      file: { filePath: `${home}/file.md`, relativePath: 'file.md', language: 'markdown' }
    }
    expect(
      await store.applyLayoutCommand({
        type: 'openEditorTab',
        workspace: command.workspace,
        contentType: 'editor',
        tabId: 'source-tab',
        fileId: command.file.filePath,
        file: command.file
      })
    ).toMatchObject({ ok: true })
    const destination = partition === 'same' ? 'local' : 'ssh:editor-test'
    const tabIds = (host: string, workspace: string) =>
      (store.getWorkspaceSession(host).unifiedTabs?.[workspace] ?? []).map((tab) => tab.id)
    expect(tabIds('local', command.workspace)).toContain('source-tab')
    const migrate = () =>
      partition === 'same'
        ? store.applyLayoutCommand(command)
        : store.moveTabToWorkspaceAcrossPartitions(command, 'local', destination)
    const release = acquireBotHomeEditorMoveHold(command.toWorkspace, [home, target])
    try {
      expect(await migrate()).toMatchObject({ ok: false, code: 'invalid_params' })
    } finally {
      release()
    }
    retireBotHomeEditorPaths(command.toWorkspace, [home, target], target)
    expect(await migrate()).toMatchObject({ ok: false, code: 'invalid_params' })
    retireBotHomeEditorPaths(command.toWorkspace, [home, target], home)
    expect(await migrate()).toMatchObject({ ok: true })
    expect(tabIds('local', command.workspace)).not.toContain('source-tab')
    expect(tabIds(destination, command.toWorkspace)).toContain('restored-tab')
    if (partition === 'cross') {
      expect(tabIds('local', command.toWorkspace)).not.toContain('restored-tab')
    }
  }
)

it('admits a new owner of a reused home while refusing stale opens from its former owner', () => {
  const first = 'folder:former'
  const next = 'folder:current'
  const file = '/reuse/a/file.md'
  retireBotHomeEditorPaths(first, ['/reuse/a', '/reuse/b'], '/reuse/b')
  retireBotHomeEditorPaths(next, ['/reuse/d', '/reuse/a'], '/reuse/a')
  expect(() => assertBotHomeEditorAdmission(next, file)).not.toThrow()
  expect(() => assertBotHomeEditorAdmission('folder:parent', file)).not.toThrow()
  expect(() => assertBotHomeEditorAdmission(first, file)).toThrow('Reopen its files')
  retireBotHomeEditorPaths(next, ['/reuse/a', '/reuse/d'], '/reuse/d')
  expect(() => assertBotHomeEditorAdmission('folder:parent', file)).toThrow('Reopen its files')
  retireBotHomeEditorPaths(first, ['/reuse/b', '/reuse/a'], '/reuse/a')
  expect(() => assertBotHomeEditorAdmission(first, file)).not.toThrow()
  expect(() => assertBotHomeEditorAdmission(next, file)).toThrow('Reopen its files')
})
