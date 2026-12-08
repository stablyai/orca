import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { fakeModel, registerModel } from './editor-save-model-fixture'
import { createEditorSaveQueue } from './editor-save-queue'
import type { EditorSaveQueue } from './editor-save-queue-contract'
import {
  __clearSelfWriteRegistryForTests,
  getRecentSelfWrite
} from '../../external-changes/editor-self-write-registry'
import {
  createEditorStore,
  createFakeEditorDisk,
  stubEditorWindowWithDisk,
  withLoadedBaselines,
  type FakeEditorDisk
} from '../../autosave/editor-autosave-controller-test-fixture'

vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionIdForFile: () => undefined
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(async (_target: unknown, _method: string, args: { content: string }) => ({
    kind: 'formatted',
    text: args.content.replace(/ {2,}/g, ' ')
  }))
}))

const PATH = '/repo/a.ts'

function tab(id: string, patch: Partial<OpenFile> = {}): OpenFile {
  return {
    id,
    filePath: PATH,
    relativePath: 'a.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    isDirty: false,
    mode: 'edit',
    ...patch
  }
}

function holdNextWrite(disk: FakeEditorDisk): () => void {
  let release = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  // The first held write has no prior write to conflict with.
  disk.fs.writeFile.mockImplementationOnce(
    async ({ filePath, content }: { filePath: string; content: string }) => {
      await gate
      disk.files.set(filePath, content)
      return { ok: true }
    }
  )
  return release
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('editor save queue: one running and one queued save per record', () => {
  let disk: FakeEditorDisk
  let store: ReturnType<typeof createEditorStore>
  let queue: EditorSaveQueue

  const edit = (id: string, text: string): void => {
    store.getState().setEditorDraft(id, text)
    store.getState().markFileDirty(id, true)
  }
  const file = (id: string): OpenFile => {
    const found = store.getState().openFiles.find((openFile) => openFile.id === id)
    if (!found) {
      throw new Error(`no tab ${id}`)
    }
    return found
  }
  const writtenContents = (): string[] => disk.fs.writeFile.mock.calls.map(([args]) => args.content)

  beforeEach(() => {
    disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [PATH]: '' }))
    store = createEditorStore()
    store.setState({ openFiles: [tab('a')] })
    withLoadedBaselines(store, disk)
    queue = createEditorSaveQueue(store)
  })

  afterEach(() => {
    queue.dispose()
    __clearSelfWriteRegistryForTests()
    vi.unstubAllGlobals()
  })

  it('coalesces requests behind a running save into one save of the latest text', async () => {
    edit('a', 'a')
    const release = holdNextWrite(disk)
    const first = queue.queueSave(file('a'), 'a')
    await flush()
    edit('a', 'ab')
    const second = queue.queueSave(file('a'), 'ab', 'autosave')
    edit('a', 'abc')
    const third = queue.queueSave(file('a'), 'abc')
    expect(third).toBe(second)

    release()
    expect(await Promise.all([first, second, third])).toEqual(['written', 'written', 'written'])
    expect(writtenContents()).toEqual(['a', 'abc'])
    expect(disk.files.get(PATH)).toBe('abc')
    expect(file('a').isDirty).toBe(false)
  })

  it('serializes two tabs writing one file (edit + unstaged diff)', async () => {
    store.setState({
      openFiles: [
        ...store.getState().openFiles,
        tab('diff', { mode: 'diff', diffSource: 'unstaged' })
      ]
    })
    withLoadedBaselines(store, disk)
    edit('a', 'from edit')
    edit('diff', 'from diff')
    const release = holdNextWrite(disk)
    const editSave = queue.queueSave(file('a'), 'from edit')
    await flush()
    const diffSave = queue.queueSave(file('diff'), 'from diff')
    await flush()
    expect(disk.fs.writeFile).toHaveBeenCalledTimes(1)

    release()
    expect(await editSave).toBe('written')
    expect(await diffSave).toBe('blocked-stale')
    expect(disk.files.get(PATH)).toBe('from edit')
  })

  it('settle (rename, delete, hot exit) drains the running and queued saves, cancelling neither', async () => {
    edit('a', 'a')
    const release = holdNextWrite(disk)
    const first = queue.queueSave(file('a'), 'a')
    await flush()
    edit('a', 'ab')
    const queued = queue.queueSave(file('a'), 'ab')
    let settled = false
    const settle = queue.settleFileSaves('a').then(() => {
      settled = true
    })
    await flush()
    expect(settled).toBe(false)

    release()
    await settle
    expect(await first).toBe('written')
    expect(await queued).toBe('written')
    expect(disk.files.get(PATH)).toBe('ab')
    expect(file('a').isDirty).toBe(false)
  })
})

describe('editor save queue: format on save', () => {
  const UNFORMATTED = 'x  =  1\n'
  const FORMATTED = 'x = 1\n'
  let disk: FakeEditorDisk
  let store: ReturnType<typeof createEditorStore>
  let queue: EditorSaveQueue
  let unregisterModel = (): void => {}

  beforeEach(() => {
    disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [PATH]: UNFORMATTED }))
    store = createEditorStore()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial state; the save path reads only these slices.
    store.setState({
      openFiles: [tab('a')],
      settings: { editorAutoSave: false, editorFormatOnSave: true },
      worktreesByRepo: {
        'repo-1': [{ id: 'wt-1', repoId: 'repo-1', hostId: 'local', path: '/repo' }]
      }
    } as never)
    withLoadedBaselines(store, disk)
    queue = createEditorSaveQueue(store)
  })

  afterEach(() => {
    unregisterModel()
    queue.dispose()
    __clearSelfWriteRegistryForTests()
    vi.unstubAllGlobals()
  })

  it('writes the formatted text into the open editor of a clean file and leaves it saved', async () => {
    const { state, model } = fakeModel(UNFORMATTED)
    unregisterModel = registerModel(model)

    expect(await queue.queueSave(store.getState().openFiles[0], UNFORMATTED, 'user')).toBe(
      'written'
    )

    expect(disk.files.get(PATH)).toBe(FORMATTED)
    expect(state.text).toBe(FORMATTED)
    expect(store.getState().openFiles[0].isDirty).toBe(false)
    expect(store.getState().editorDrafts.a).toBeUndefined()
    expect(getRecentSelfWrite(PATH)?.content).toBe(FORMATTED)
  })

  it('leaves an edited file saved with the formatted draft settled', async () => {
    store.getState().setEditorDraft('a', UNFORMATTED)
    store.getState().markFileDirty('a', true)

    expect(await queue.queueSave(store.getState().openFiles[0], UNFORMATTED, 'user')).toBe(
      'written'
    )

    expect(disk.files.get(PATH)).toBe(FORMATTED)
    expect(store.getState().openFiles[0].isDirty).toBe(false)
    expect(store.getState().editorDrafts.a).toBeUndefined()
  })

  it('does not mark a clean file dirty when the formatter returns the same text', async () => {
    disk.files.set(PATH, FORMATTED)
    withLoadedBaselines(store, disk)

    await queue.queueSave(store.getState().openFiles[0], FORMATTED, 'user')

    expect(store.getState().openFiles[0].isDirty).toBe(false)
    expect(store.getState().editorDrafts.a).toBeUndefined()
  })
})
