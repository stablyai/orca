// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { joinPath } from '@/lib/path'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import type { FsChangeEvent } from '../../../../../../shared/file-watch/filesystem-change-event'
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

const windowsRoot = 'C:\\repo'

const del = (path: string): FsChangeEvent => ({ kind: 'delete', absolutePath: `${root}/${path}` })
const create = (path: string, isDirectory?: boolean): FsChangeEvent => ({
  kind: 'create',
  absolutePath: `${root}/${path}`,
  isDirectory
})
const createDir = (path: string): FsChangeEvent => create(path, true)
const createFile = (path: string): FsChangeEvent => create(path, false)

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

const LATER = EXTERNAL_MUTATION_DEBOUNCE_MS * 4

describe('editor external watch folder deletes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    useAppStore.setState(initial, true)
  })

  it('marks every tab below a folder moved away, but not tabs in prefix siblings', async () => {
    // The @parcel/watcher fallback reports `mv dir dir2` as exactly these two events.
    const open = ['dir/a.ts', 'dir/sub/b.ts', 'dir2/c.ts', 'dirx.ts', 'other/dir/d.ts']
    expect(await marksAfter(open, [[del('dir'), createDir('dir2')]])).toEqual([
      'dir/a.ts:deleted',
      'dir/sub/b.ts:deleted'
    ])
  })

  it('follows the Rust watcher shape, which adds a create for every file in a moved-in folder', async () => {
    const open = ['dir/a.ts', 'dir/sub/b.ts']
    const away = [del('dir'), createDir('dir2'), createFile('dir2/a.ts'), createDir('dir2/sub')]
    const back = [del('dir2'), createDir('dir'), createFile('dir/a.ts'), createDir('dir/sub')]
    // Same-basename creates elsewhere never relabel tabs below a deleted folder.
    expect(await marksAfter(open, [[...away, createFile('dir2/sub/b.ts')]])).toEqual([
      'dir/a.ts:deleted',
      'dir/sub/b.ts:deleted'
    ])
    useAppStore.setState(initial, true)
    const steps = [away, { disk: open }, [...back, createFile('dir/sub/b.ts')]]
    expect(await marksAfter(open, steps, LATER)).toEqual([])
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

  it('leaves tabs below a deleted folder to their own events when the disk cannot answer', async () => {
    // An older runtime without the batch existence check, or a failed probe.
    for (const disk of ['unverifiable', 'probe fails'] as const) {
      useAppStore.setState(initial, true)
      const steps = [{ disk }, [del('dir'), del('dir/b.ts')], [createDir('dir')]]
      expect(await marksAfter(['dir/a.ts', 'dir/b.ts'], steps)).toEqual(['dir/b.ts:deleted'])
    }
  })

  it('still marks a file deleted on its own when its folder is recreated empty', async () => {
    // `rm -rf dir && mkdir dir`
    expect(
      await marksAfter(['dir/a.ts'], [[del('dir/a.ts'), del('dir')], [createDir('dir')]])
    ).toEqual(['dir/a.ts:deleted'])
  })

  it('still marks a file deleted on its own when the folder delete and create arrive in later batches', async () => {
    const steps = [
      [del('dir/a.ts')],
      { disk: 'unverifiable' as const },
      [del('dir')],
      [createDir('dir')]
    ]
    expect(await marksAfter(['dir/a.ts'], steps, 100)).toEqual(['dir/a.ts:deleted'])
  })

  it('clears the marks of files that exist again when the folder is moved back later', async () => {
    const steps = [
      [del('dir'), createDir('dir2')],
      { disk: ['dir/a.ts'] },
      [del('dir2'), create('dir')] // a create whose stat failed may still be the folder
    ]
    expect(await marksAfter(['dir/a.ts', 'dir/b.ts'], steps, LATER)).toEqual(['dir/b.ts:deleted'])
  })

  it('marks the edit tab whether its markdown preview comes before or after it', async () => {
    const openWithPreview = (previewFirst: boolean) => (): void => {
      const editId = openEditTab('dir/a.md')
      const edit = useAppStore.getState().openFiles.find((file) => file.id === editId)
      if (!edit) {
        throw new Error('edit tab missing')
      }
      const preview = {
        ...edit,
        id: `markdown-preview::${editId}`,
        mode: 'markdown-preview' as const
      }
      useAppStore.setState({ openFiles: previewFirst ? [preview, edit] : [edit, preview] })
    }
    for (const events of [[del('dir')], [del('dir/a.md')]]) {
      for (const previewFirst of [true, false]) {
        useAppStore.setState(initial, true)
        expect(await marksAfter(openWithPreview(previewFirst), [events])).toEqual([
          'dir/a.md:deleted'
        ])
      }
    }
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

describe('editor external watch case-only renames', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.useRealTimers()
    useAppStore.setState(initial, true)
  })

  // `git mv readme.md README.md`, Explorer, and a branch switch all report a delete and a create of one file.
  const caseOnlyRename = (worktreePath: string): FsChangeEvent[] => [
    { kind: 'delete', absolutePath: joinPath(worktreePath, 'readme.md') },
    { kind: 'create', absolutePath: joinPath(worktreePath, 'README.md'), isDirectory: false }
  ]
  const reloadedPaths = (): string[] =>
    vi
      .mocked(scheduleDebouncedEditorExternalReload)
      .mock.calls.map(([notification]) => notification.relativePath)

  // A Windows drive or an APFS volume that folds case keeps the old spelling resolving.
  it.each([windowsRoot, root])('keeps and reloads a clean tab under %s', async (worktreePath) => {
    const steps = [{ disk: ['readme.md'] }, caseOnlyRename(worktreePath)]
    expect(await marksAfter(['readme.md'], steps, 0, worktreePath)).toEqual([])
    expect(reloadedPaths()).toEqual(['readme.md'])
  })

  it('checks a dirty tab against the disk', async () => {
    let tabId = ''
    const open = (): void => {
      tabId = openEditTab('readme.md', windowsRoot)
      useAppStore.getState().markFileDirty(tabId, true)
    }
    await marksAfter(open, [{ disk: ['readme.md'] }, caseOnlyRename(windowsRoot)], 0, windowsRoot)
    expect(vi.mocked(scheduleEditorChangedOnDiskMark).mock.calls.map(([, , ids]) => ids)).toEqual([
      [tabId]
    ])
  })
})
