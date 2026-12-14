import { afterEach, expect, it, vi } from 'vitest'
import { attachEditorAutosaveController } from '@/components/editor/autosave/editor-autosave-controller'
import {
  ORCA_EDITOR_SAVE_FILE_EVENT,
  requestEditorFileSave
} from '@/components/editor/autosave/editor-autosave'
import { discardEditorGenerations } from '@/components/editor/save/flush/editor-discard-epoch'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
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
  executionHostId: 'local',
  root: '/repo',
  relativePath: 'src/task.py'
} as const

afterEach(() => {
  vi.unstubAllGlobals()
})

function fixture(relativePath: string = request.relativePath) {
  const path = `/repo/${relativePath}`
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [path]: 'old' }))
  const store = createEditorStore()
  const file = {
    id: path,
    filePath: path,
    relativePath,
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
  const edit = (text: string) => {
    store.getState().setEditorDraft(path, text)
    store.getState().markFileDirty(path, true)
  }
  Object.assign(disk.fs, { findSymlinkBelowRoot: async () => null })
  let approved = true
  Object.assign(window.api, {
    plugins: {
      isEditorSaveActive: async (requestId: string) => approved && requestId === request.requestId
    }
  })
  const revoke = () => {
    approved = false
  }
  return { disk, store, edit, stop, revoke }
}

it('saves a POSIX filename unchanged through the open editor', async () => {
  const relativePath = 'src/a:b.'
  const { disk, store, edit, stop } = fixture(relativePath)
  try {
    edit('saved')
    const result = await savePluginEditorFile({ ...request, relativePath }, store)
    expect(result).toMatchObject({ ok: true })
    expect(disk.files.get('/repo/src/a:b.')).toBe('saved')
  } finally {
    stop()
  }
})

it('saves the open buffer through the guarded queue and refuses a link swapped in during the save', async () => {
  const { disk, store, edit, stop } = fixture()
  try {
    edit('saved')
    const twin = { ...request, executionHostId: 'ssh:twin' as const }
    expect(await savePluginEditorFile(twin, store)).toMatchObject({ ok: false })
    expect(disk.files.get(filePath)).toBe('old')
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

it.each(['discard', 'revoke', 'already written'])('queued save after %s', async (reason) => {
  const { disk, store, edit, stop, revoke } = fixture()
  const writing = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  disk.fs.writeFile.mockImplementationOnce(async ({ content }: { content: string }) => {
    writing.resolve()
    await release.promise
    disk.files.set(filePath, content)
    return { ok: true }
  })
  try {
    edit('first')
    const running = requestEditorFileSave({ fileId: filePath })
    await writing.promise
    if (reason !== 'already written') {
      edit('second')
    }
    const queued = Promise.withResolvers<void>()
    window.addEventListener(ORCA_EDITOR_SAVE_FILE_EVENT, () => queued.resolve(), { once: true })
    const pending = savePluginEditorFile(request, store)
    await queued.promise
    if (reason === 'discard') {
      discardEditorGenerations(editorBufferIdOfView(store.getState(), filePath), [filePath])
      store.getState().markFileDirty(filePath, false)
      store.getState().clearEditorDraft(filePath)
    } else if (reason === 'revoke') {
      revoke()
    }
    release.resolve()
    await running
    expect(await pending).toMatchObject({ ok: reason === 'already written' })
    expect(disk.files.get(filePath)).toBe('first')
  } finally {
    release.resolve()
    stop()
  }
})
