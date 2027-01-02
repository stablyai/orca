// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { joinPath } from '@/lib/path'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import type { FsChangeEvent } from '#shared/file-watch/filesystem-change-event'
import {
  buildEditorExternalWatchEventHandler,
  EXTERNAL_MUTATION_DEBOUNCE_MS
} from './editor-external-watch-event-reconciliation'
import type * as DiskVerification from './editor-external-watch-disk-verification'
import {
  scheduleDebouncedEditorExternalReload,
  scheduleEditorChangedOnDiskMark
} from './editor-external-watch-disk-verification'

vi.mock('@/runtime/files/metadata/runtime-path-existence-batch', () => ({
  runtimePathsExist: vi.fn()
}))
vi.mock('./editor-external-watch-disk-verification', async (importOriginal) => ({
  ...(await importOriginal<typeof DiskVerification>()),
  scheduleDebouncedEditorExternalReload: vi.fn(),
  scheduleEditorChangedOnDiskMark: vi.fn()
}))

const initial = useAppStore.getState()
const root = '/repo'

const del = (path: string): FsChangeEvent => ({ kind: 'delete', absolutePath: `${root}/${path}` })
const create = (path: string, isDirectory?: boolean): FsChangeEvent => ({
  kind: 'create',
  absolutePath: `${root}/${path}`,
  isDirectory
})
const createDir = (path: string): FsChangeEvent => create(path, true)

const openEditTab = (relativePath: string, base = root): string => {
  const filePath = joinPath(base, relativePath)
  const id = `wt::${filePath}`
  useAppStore.setState((state) => ({
    openFiles: [
      ...state.openFiles,
      {
        id,
        filePath,
        relativePath,
        worktreeId: 'wt',
        language: 'typescript',
        isDirty: false,
        mode: 'edit'
      }
    ]
  }))
  return id
}

type Disk = { disk: string[] | 'unverifiable' | 'probe fails' }

/** Steps are watch batches, or a change to what the disk answers from then on. */
async function marksAfter(
  open: string[] | (() => void),
  steps: (FsChangeEvent[] | Disk)[],
  gapMs = 0,
  worktreePath = root
): Promise<string[]> {
  let disk: Disk['disk'] = []
  vi.mocked(runtimePathsExist).mockImplementation(async (_context, paths) => {
    if (disk === 'probe fails') {
      throw new Error('probe failed')
    }
    const existing = disk
    return paths.map((path) =>
      existing === 'unverifiable'
        ? { error: 'unverifiable' }
        : { exists: existing.includes(path.slice(worktreePath.length + 1)) }
    )
  })
  if (typeof open === 'function') {
    open()
  } else {
    open.forEach((relativePath) => openEditTab(relativePath, worktreePath))
  }
  const { handleFsChanged, dispose } = buildEditorExternalWatchEventHandler(() => ({
    worktreeId: 'wt',
    worktreePath,
    connectionId: undefined,
    runtimeEnvironmentId: null
  }))
  for (const step of steps) {
    if ('disk' in step) {
      disk = step.disk
      continue
    }
    handleFsChanged({ worktreePath, events: step })
    await vi.advanceTimersByTimeAsync(gapMs)
  }
  await vi.advanceTimersByTimeAsync(EXTERNAL_MUTATION_DEBOUNCE_MS)
  dispose()
  return useAppStore
    .getState()
    .openFiles.filter((file) => file.externalMutation)
    .map((file) => `${file.relativePath}:${file.externalMutation}`)
    .sort()
}

describe('editor external watch folder deletes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    useAppStore.setState(initial, true)
  })

  // Data loss: a diff stayed marked after its file came back, so autosave never wrote the text typed in it.
  it('marks the file tab and the unstaged diff of a file until it is back', async () => {
    const open = (): void => {
      openEditTab('a.ts')
      useAppStore.setState(({ openFiles: [tab] }) => ({
        openFiles: [tab, { ...tab, id: 'diff', mode: 'diff', diffSource: 'unstaged' }]
      }))
    }
    expect(await marksAfter(open, [[del('a.ts')]])).toEqual(['a.ts:deleted', 'a.ts:deleted'])
    expect(await marksAfter([], [[create('a.ts')]])).toEqual([])
  })

  // Data loss: a save before `git add` skips a marked tab, so the text typed in it was not staged.
  it('unmarks an unsaved diff when an overflow dropped the return of its file', async () => {
    const overflow: FsChangeEvent[] = [{ kind: 'overflow', absolutePath: root }]
    const open = (): void => {
      openEditTab('a.ts')
      useAppStore.setState(({ openFiles: [tab] }) => ({
        openFiles: [{ ...tab, id: 'diff', mode: 'diff', diffSource: 'unstaged', isDirty: true }]
      }))
    }
    expect(await marksAfter(open, [[del('a.ts')]])).toEqual(['a.ts:deleted'])
    expect(await marksAfter([], [overflow])).toEqual(['a.ts:deleted'])
    expect(await marksAfter([], [{ disk: ['a.ts'] }, overflow])).toEqual([])
    // The overflow can also arrive while the delete still waits for its debounce.
    expect(await marksAfter([], [[del('a.ts')], { disk: ['a.ts'] }, overflow])).toEqual([])
    const checked = vi.mocked(scheduleEditorChangedOnDiskMark).mock.calls
    expect(checked.map(([, , fileIds]) => fileIds)).toEqual([['diff'], ['diff']])
  })

  it('marks every tab below a folder moved away, but not tabs in prefix siblings', async () => {
    // The @parcel/watcher fallback reports `mv dir dir2` as exactly these two events.
    const open = ['dir/a.ts', 'dir/sub/b.ts', 'dir2/c.ts', 'dirx.ts', 'other/dir/d.ts']
    expect(await marksAfter(open, [[del('dir'), createDir('dir2')]])).toEqual([
      'dir/a.ts:deleted',
      'dir/sub/b.ts:deleted'
    ])
  })

  it('keeps the tabs when the folder is moved back within the debounce window', async () => {
    const open = ['dir/a.ts', 'dir/b.ts']
    expect(await marksAfter(open, [[del('dir')], { disk: open }, [createDir('dir')]])).toEqual([])
  })

  it('marks the tabs when an empty or different folder takes over the moved folder path', async () => {
    const open = ['dir/a.ts', 'dir/sub/b.ts']
    const replaced = [[del('dir'), createDir('dir.bak'), createDir('dir')]]
    expect(await marksAfter(open, replaced)).toEqual(['dir/a.ts:deleted', 'dir/sub/b.ts:deleted'])
    useAppStore.setState(initial, true)
    const nested = [[del('dir/sub')], { disk: ['dir/a.ts'] }, [createDir('dir/sub')]]
    expect(await marksAfter(open, nested, 100)).toEqual(['dir/sub/b.ts:deleted'])
  })

  it('re-checks dirty and clean tabs below a folder swapped back from disk', async () => {
    let dirtyId = ''
    const open = (): void => {
      openEditTab('dir/clean.ts')
      dirtyId = openEditTab('dir/dirty.ts')
      useAppStore.getState().markFileDirty(dirtyId, true)
      useAppStore.getState().markFileDirty(openEditTab('dir/gone.ts'), true)
    }
    const steps = [{ disk: ['dir/clean.ts', 'dir/dirty.ts'] }, [del('dir')], [createDir('dir')]]
    expect(await marksAfter(open, steps)).toEqual(['dir/gone.ts:deleted'])
    const reloaded = vi.mocked(scheduleDebouncedEditorExternalReload).mock.calls
    expect(reloaded.map(([notification]) => notification.relativePath)).toEqual(['dir/clean.ts'])
    const checked = vi.mocked(scheduleEditorChangedOnDiskMark).mock.calls
    expect(checked.map(([, , fileIds]) => fileIds)).toEqual([[dirtyId]])
  })
})
