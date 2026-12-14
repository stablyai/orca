import { afterEach, expect, it, vi } from 'vitest'
import { attachEditorAutosaveController } from '@/components/editor/autosave/editor-autosave-controller'
import {
  createEditorStore,
  createFakeEditorDisk,
  stubEditorWindowWithDisk,
  withLoadedBaselines
} from '@/components/editor/autosave/editor-autosave-controller-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { savePluginEditorFile } from './plugin-editor-save'

const filePath = '/repo/src/task.py'
const request = {
  kind: 'save-file',
  requestId: 'save',
  worktreeId: 'wt-1',
  root: '/repo',
  relativePath: 'src/task.py'
} as const

afterEach(() => {
  vi.unstubAllGlobals()
})

it('saves the open buffer through the guarded queue and refuses a link swapped in during the save', async () => {
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [filePath]: 'old' }))
  const store = createEditorStore()
  const file = {
    id: filePath,
    filePath,
    relativePath: 'src/task.py',
    language: 'python',
    worktreeId: 'wt-1',
    isDirty: false,
    mode: 'edit' as const
  }
  store.setState({
    worktreesByRepo: {
      'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId: 'local' })]
    },
    openFiles: [file],
    settings: { ...store.getState().settings!, editorAutoSave: false }
  })
  withLoadedBaselines(store, disk)
  const stop = attachEditorAutosaveController(store)
  try {
    const edit = (text: string) => {
      store.getState().setEditorDraft(filePath, text)
      store.getState().markFileDirty(filePath, true)
    }
    Object.assign(disk.fs, { findSymlinkBelowRoot: async () => null })
    edit('saved')
    expect(await savePluginEditorFile(request, store)).toEqual({ ok: true, requestId: 'save' })
    expect(disk.files.get(filePath)).toBe('saved')
    expect(store.getState().openFiles[0].isDirty).toBe(false)
    expect(await savePluginEditorFile(request, store)).toEqual({ ok: true, requestId: 'save' })
    edit('keep dirty')
    let link: string | null = null
    Object.assign(disk.fs, {
      findSymlinkBelowRoot: async () => {
        const found = link
        link = '/repo/src'
        return found
      }
    })
    expect(await savePluginEditorFile(request, store)).toMatchObject({ ok: false })
    expect(disk.files.get(filePath)).toBe('saved')
    expect(store.getState().openFiles[0].isDirty).toBe(true)
    Object.assign(disk.fs, { findSymlinkBelowRoot: async () => null })
    store.setState({ openFiles: [{ ...store.getState().openFiles[0], readOnly: true }] })
    expect(await savePluginEditorFile(request, store)).toMatchObject({ ok: false })
    expect(disk.files.get(filePath)).toBe('saved')
    expect(
      await savePluginEditorFile({ ...request, relativePath: 'closed.py' }, store)
    ).toMatchObject({ ok: false })
  } finally {
    stop()
  }
})
