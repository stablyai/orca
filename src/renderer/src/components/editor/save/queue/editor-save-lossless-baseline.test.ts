import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { createEditorStore } from '../../autosave/editor-autosave-controller-test-fixture'
import { createEditorSaveQueue } from './editor-save-queue'
import { GUARDED_PATH, openGuardedFile, stubGuardedDisk } from './editor-save-guarded-disk-fixture'
import { isAutosaveSuspendedForFile } from '@/lib/editor/autosave/editor-autosave'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { __clearNonUtf8AutosavePausesForTests } from '@/lib/editor/autosave/editor-non-utf8-autosave-pause'

vi.mock('sonner', () => ({ toast: { warning: vi.fn() } }))

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.mocked(toast.warning).mockClear()
  __clearNonUtf8AutosavePausesForTests()
})

it('pauses autosave once for a non-UTF-8 file until a confirmed explicit save converts it', async () => {
  const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString('utf8')
  const disk = stubGuardedDisk({ [GUARDED_PATH]: latin1 })
  const store = createEditorStore()
  openGuardedFile(store, { baseline: latin1, draft: `${latin1}!` })
  const queue = createEditorSaveQueue(store)
  try {
    const file = (): NonNullable<ReturnType<typeof store.getState>['openFiles'][0]> =>
      store.getState().openFiles[0]!
    expect(await queue.queueSave(file(), `${latin1}!`, 'autosave')).toBe('failed')
    expect(await queue.queueSave(file(), `${latin1}!`, 'autosave')).toBe('failed')
    expect(disk.writeFile).toHaveBeenCalledTimes(1)
    expect(toast.warning).toHaveBeenCalledTimes(1)
    expect(vi.mocked(toast.warning).mock.calls[0]?.[0]).toContain("isn't UTF-8 text")

    expect(await queue.queueSave(file(), `${latin1}!`, 'user')).toBe('not-utf8')
    expect(disk.files.get(GUARDED_PATH)).toBe(latin1)
    expect(await queue.queueSave(file(), `${latin1}!`, 'convert')).toBe('written')
    expect(disk.files.get(GUARDED_PATH)).toBe(`${latin1}!`)
    expect(isAutosaveSuspendedForFile(file(), store.getState())).toBe(false)
  } finally {
    queue.dispose()
  }
})

it('asks before Overwrite writes characters the tab could not read', async () => {
  const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]).toString('utf8')
  const disk = stubGuardedDisk({ [GUARDED_PATH]: 'café, saved as UTF-8 by an agent' })
  const store = createEditorStore()
  store.setState({ settings: { ...getDefaultSettings('/home'), editorInsertFinalNewline: true } })
  openGuardedFile(store, { baseline: latin1, draft: `${latin1}!` })
  const queue = createEditorSaveQueue(store)
  try {
    const file = store.getState().openFiles[0]!
    expect(await queue.queueSave(file, `${latin1}!`, 'overwrite')).toBe('not-utf8')
    expect(disk.files.get(GUARDED_PATH)).toBe('café, saved as UTF-8 by an agent')
    expect(store.getState().editorDrafts[file.id]).toBe(`${latin1}!`)
    expect(await queue.queueSave(file, `${latin1}!`, 'overwrite-convert')).toBe('written')
    expect(disk.files.get(GUARDED_PATH)).toBe(`${latin1}!\n`)
  } finally {
    queue.dispose()
  }
})
