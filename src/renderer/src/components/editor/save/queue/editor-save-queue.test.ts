import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { createEditorSaveQueue } from './editor-save-queue'
import { discardEditorGenerations, EditorSaveDiscardedError } from '../flush/editor-discard-epoch'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import type { EditorSaveQueue } from './editor-save-queue-contract'
import { __clearSelfWriteRegistryForTests } from '../../external-changes/editor-self-write-registry'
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

  it('keeps every guard when a stronger save, another plugin and a plain save join', async () => {
    edit('a', 'first')
    const release = holdNextWrite(disk)
    const first = queue.queueSave(file('a'), 'first')
    await flush()
    edit('a', 'guarded')
    const guards: string[] = []
    const guarded = queue.queueSave(file('a'), 'guarded', 'user', async () => {
      guards.push('first')
    })
    const overwrite = queue.queueSave(file('a'), 'guarded', 'overwrite')
    const denied = queue.queueSave(file('a'), 'guarded', 'user', async () => {
      guards.push('second')
      throw new Error('link replaced the file')
    })
    const plain = queue.queueSave(file('a'), 'guarded', 'overwrite')
    const auto = queue.queueSave(file('a'), 'guarded', 'autosave')
    release()
    await first
    const results = await Promise.allSettled([guarded, overwrite, denied, plain, auto])
    expect(results.every((result) => result.status === 'rejected')).toBe(true)
    expect(guards).toEqual(['first', 'second'])
    expect(disk.files.get(PATH)).toBe('first')
  })

  it('rejects a discarded guarded request without lending it the next generation’s write', async () => {
    edit('a', 'first')
    const release = holdNextWrite(disk)
    const first = queue.queueSave(file('a'), 'first')
    await flush()
    edit('a', 'discarded')
    const discarded = queue.queueSave(file('a'), 'discarded', 'user', async () => {
      throw new Error('discarded guard reached the next write')
    })
    discardEditorGenerations(editorBufferIdOfView(store.getState(), 'a'), ['a'])
    edit('a', 'fresh')
    const fresh = queue.queueSave(file('a'), 'fresh')
    release()
    await first
    await expect(discarded).rejects.toBeInstanceOf(EditorSaveDiscardedError)
    await expect(fresh).resolves.toBe('written')
    expect(writtenContents()).toEqual(['first', 'fresh'])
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
