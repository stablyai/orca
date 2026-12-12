import { describe, expect, it } from 'vitest'
import { createEditorTabsStore } from '../editor-slice-test-harness'

describe('openFile existing-tab refresh for read-only grants', () => {
  it('converges a clean existing tab to readOnly when re-opened with a read-only host grant', () => {
    const store = createEditorTabsStore()
    store.getState().openFile({
      filePath: '/srv/repo-b/photo.png',
      relativePath: '/srv/repo-b/photo.png',
      worktreeId: 'folder:fw-chat',
      runtimeEnvironmentId: 'env-linux',
      language: 'plaintext',
      mode: 'edit',
      terminalArtifactGrantId: 'grant-old'
    })

    store.getState().openFile({
      filePath: '/srv/repo-b/photo.png',
      relativePath: '/srv/repo-b/photo.png',
      worktreeId: 'folder:fw-chat',
      runtimeEnvironmentId: 'env-linux',
      language: 'plaintext',
      mode: 'edit',
      terminalArtifactGrantId: 'grant-ro-2',
      readOnly: true
    })

    const file = store.getState().openFiles.find((f) => f.filePath === '/srv/repo-b/photo.png')
    expect(file?.terminalArtifactGrantId).toBe('grant-ro-2')
    expect(file?.readOnly).toBe(true)
  })

  it('preserves a dirty writable tab and its existing grant instead of overwriting with a read-only grant', () => {
    const store = createEditorTabsStore()
    store.getState().openFile({
      filePath: '/srv/repo-b/notes.txt',
      relativePath: '/srv/repo-b/notes.txt',
      worktreeId: 'folder:fw-chat',
      runtimeEnvironmentId: 'env-linux',
      language: 'plaintext',
      mode: 'edit',
      terminalArtifactGrantId: 'grant-rw-1'
    })
    const opened = store.getState().openFiles.find((f) => f.filePath === '/srv/repo-b/notes.txt')!
    store.getState().setEditorDraft(opened.id, 'unsaved edits')
    store.getState().markFileDirty(opened.id, true)

    store.getState().openFile({
      filePath: '/srv/repo-b/notes.txt',
      relativePath: '/srv/repo-b/notes.txt',
      worktreeId: 'folder:fw-chat',
      runtimeEnvironmentId: 'env-linux',
      language: 'plaintext',
      mode: 'edit',
      terminalArtifactGrantId: 'grant-ro-2',
      readOnly: true
    })

    const file = store.getState().openFiles.find((f) => f.id === opened.id)
    expect(file?.readOnly).toBeUndefined()
    expect(file?.isDirty).toBe(true)
    expect(file?.terminalArtifactGrantId).toBe('grant-rw-1')
    expect(store.getState().editorDrafts[opened.id]).toBe('unsaved edits')
  })

  it('keeps View Log unable to downgrade an already writable tab, while normal open unlocks View Log', () => {
    const store = createEditorTabsStore()
    store.getState().openFile({
      filePath: '/repo/app.log',
      relativePath: 'app.log',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    })

    store.getState().openFile({
      filePath: '/repo/app.log',
      relativePath: 'app.log',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit',
      readOnly: true,
      liveTail: true
    })

    const stayedWritable = store.getState().openFiles.find((f) => f.filePath === '/repo/app.log')
    expect(stayedWritable?.readOnly).toBeUndefined()
    expect(stayedWritable?.liveTail).toBeUndefined()

    store.getState().openFile({
      filePath: '/repo/other.log',
      relativePath: 'other.log',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit',
      readOnly: true,
      liveTail: true
    })
    store.getState().openFile({
      filePath: '/repo/other.log',
      relativePath: 'other.log',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    })

    const unlocked = store.getState().openFiles.find((f) => f.filePath === '/repo/other.log')
    expect(unlocked?.readOnly).toBeUndefined()
    expect(unlocked?.liveTail).toBeUndefined()
  })
})
