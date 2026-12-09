// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostDirectoryListing } from '../../../../../../shared/file-listing/host-directory-browse'
import type * as HostModeModule from './file-explorer-host-mode'
import type { HostBrowseSource } from './file-explorer-host-mode'
import {
  useFileExplorerHostBrowser,
  type FileExplorerHostBrowser
} from './use-file-explorer-host-browser'
import { HostFileRefusal } from '../../../terminal-pane/host-files/host-file-refusal'

const { fetchListingMock, resolveEntryMock, openHostFileMock } = vi.hoisted(() => ({
  fetchListingMock: vi.fn(),
  resolveEntryMock: vi.fn(),
  openHostFileMock: vi.fn()
}))

vi.mock('./file-explorer-host-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof HostModeModule>()),
  fetchHostDirectoryListing: fetchListingMock,
  resolveHostEntry: resolveEntryMock
}))
vi.mock('./file-explorer-host-open', () => ({ openHostFile: openHostFileMock }))
const { toastErrorMock } = vi.hoisted(() => ({ toastErrorMock: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastErrorMock } }))
vi.mock('../../../terminal-pane/host-files/host-file-refusal', () => ({
  HostFileRefusal: class HostFileRefusal extends Error {}
}))

function listingFor(path: string, flavor: 'posix' | 'win32' = 'posix'): HostDirectoryListing {
  return { resolvedPath: path, entries: [], pathFlavor: flavor }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

type Props = {
  active: boolean
  visit?: string
  source?: HostBrowseSource | null
  worktreePath?: string
  query?: string
}

const local: HostBrowseSource = { kind: 'local' }
const unfiltered = { query: '', showDotfiles: true }

let root: Root
let latest: FileExplorerHostBrowser

function Harness(props: Props): null {
  const {
    active,
    visit = '1',
    source = local,
    worktreePath = '/home/allen/codes',
    query = ''
  } = props
  latest = useFileExplorerHostBrowser({
    source,
    worktreePath,
    visitKey: active ? visit : null,
    worktreeId: 'wt-1',
    filter: { query, showDotfiles: true }
  })
  return null
}

async function render(props: Props): Promise<void> {
  await act(async () => {
    root.render(<Harness {...props} />)
    await flush()
  })
}

async function run(action: () => void): Promise<void> {
  await act(async () => {
    action()
    await flush()
  })
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  fetchListingMock.mockReset()
  fetchListingMock.mockImplementation(async (_source: HostBrowseSource, path: string) =>
    listingFor(path, /^[A-Z]:/.test(path) ? 'win32' : 'posix')
  )
  resolveEntryMock.mockReset()
  openHostFileMock.mockReset()
  toastErrorMock.mockReset()
  root = createRoot(document.createElement('div'))
})

afterEach(() => {
  act(() => root.unmount())
})

describe('useFileExplorerHostBrowser', () => {
  it('stays idle in Project mode', async () => {
    await render({ active: false })

    expect(fetchListingMock).not.toHaveBeenCalled()
    expect(latest.listing).toBeNull()
    expect(latest.canNavigateUp).toBe(false)
  })

  it('navigates to breadcrumb targets and cannot climb above /', async () => {
    await render({ active: true })

    await run(() => latest.navigate('/'))
    expect(latest.listing?.resolvedPath).toBe('/')
    expect(latest.canNavigateUp).toBe(false)

    const calls = fetchListingMock.mock.calls.length
    await run(() => latest.navigateUp())
    expect(fetchListingMock.mock.calls.length).toBe(calls)
  })

  it('walks Windows paths up to the drive root, then the drive list', async () => {
    await render({ active: true, worktreePath: 'C:\\Users\\allen\\codes' })

    await run(() => latest.navigateUp())
    expect(latest.listing?.resolvedPath).toBe('C:\\Users\\allen')

    await run(() => latest.navigate('C:\\'))
    await run(() => latest.navigateUp())
    expect(fetchListingMock).toHaveBeenLastCalledWith(local, '/', unfiltered, undefined)
  })

  it('browses a runtime host and opens a granted outside file at its canonical path', async () => {
    const runtime: HostBrowseSource = {
      kind: 'runtime',
      environmentId: 'env-1',
      executionHostId: 'ssh:box'
    }
    await render({ active: true, source: runtime, worktreePath: '/Data2/allen921103/project' })

    await run(() => latest.navigateUp())
    resolveEntryMock.mockResolvedValueOnce({
      kind: 'directory',
      realPath: '/Data2/allen921103/other',
      workspaceRelativePath: null
    })
    await run(() => latest.activateEntry({ name: 'other', isDirectory: true, isSymlink: false }))
    expect(fetchListingMock).toHaveBeenLastCalledWith(
      runtime,
      '/Data2/allen921103/other',
      unfiltered,
      undefined
    )

    resolveEntryMock.mockResolvedValueOnce({
      kind: 'file',
      realPath: '/srv/real/notes.md',
      workspaceRelativePath: null,
      grantId: 'grant-1'
    })
    await run(() => latest.activateEntry({ name: 'notes.md', isDirectory: false, isSymlink: true }))
    expect(resolveEntryMock).toHaveBeenLastCalledWith(
      runtime,
      '/Data2/allen921103/other/notes.md',
      { name: 'notes.md', isDirectory: false, isSymlink: true },
      { worktreeId: 'wt-1', worktreePath: '/Data2/allen921103/project' }
    )
    expect(openHostFileMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        plan: { kind: 'external', filePath: '/srv/real/notes.md', grantId: 'grant-1' },
        source: runtime
      })
    )
  })

  it('ignores a slow listing that a newer navigation superseded', async () => {
    await render({ active: true })
    const slow = Promise.withResolvers<HostDirectoryListing>()
    fetchListingMock.mockImplementationOnce(() => slow.promise)

    await run(() => latest.navigate('/slow'))
    await run(() => latest.navigate('/fast'))
    await run(() => slow.resolve(listingFor('/slow')))

    expect(latest.listing?.resolvedPath).toBe('/fast')
  })

  it('follows symlinked directories and opens resolved files', async () => {
    await render({ active: true })
    await run(() => latest.navigateUp())

    resolveEntryMock.mockResolvedValueOnce({
      kind: 'directory',
      realPath: '/mnt/data',
      workspaceRelativePath: null
    })
    await run(() => latest.activateEntry({ name: 'data', isDirectory: false, isSymlink: true }))
    expect(fetchListingMock).toHaveBeenLastCalledWith(
      local,
      '/home/allen/data',
      unfiltered,
      undefined
    )

    resolveEntryMock.mockResolvedValueOnce({
      kind: 'file',
      realPath: '/home/allen/data/x.txt',
      workspaceRelativePath: null
    })
    await run(() => latest.activateEntry({ name: 'x.txt', isDirectory: false, isSymlink: false }))
    expect(openHostFileMock).toHaveBeenCalledWith(
      expect.objectContaining({
        plan: { kind: 'external', filePath: '/home/allen/data/x.txt' },
        worktreeId: 'wt-1'
      })
    )
  })

  it('starts each new visit at the workspace root', async () => {
    await render({ active: true, visit: '1' })
    await run(() => latest.navigateUp())

    await render({ active: false, visit: '1' })
    expect(latest.listing).toBeNull()

    await render({ active: true, visit: '2' })
    expect(latest.listing?.resolvedPath).toBe('/home/allen/codes')
  })

  it.each([
    {
      name: 'the user navigates elsewhere',
      entry: { name: 'link', isDirectory: false, isSymlink: true },
      interrupt: () => run(() => latest.navigate('/var')),
      after: () => expect(latest.listing?.resolvedPath, 'the new folder stays shown').toBe('/var')
    },
    {
      name: 'the visit ends',
      entry: { name: 'notes.md', isDirectory: false, isSymlink: false },
      interrupt: () => render({ active: false })
    }
  ])('drops a slow click resolution once $name', async ({ entry, interrupt, after }) => {
    await render({ active: true })
    const click = Promise.withResolvers<unknown>()
    resolveEntryMock.mockImplementationOnce(() => click.promise)

    await run(() => latest.activateEntry(entry))
    await interrupt()
    await run(() =>
      click.resolve({
        kind: 'file',
        realPath: `/home/allen/codes/${entry.name}`,
        workspaceRelativePath: null
      })
    )

    after?.()
    expect(openHostFileMock).not.toHaveBeenCalled()
  })

  it("shows the host's own refusal for a file it will not open", async () => {
    await render({ active: true })
    resolveEntryMock.mockRejectedValueOnce(
      new HostFileRefusal('Update Orca on hostbox to open files outside its workspaces')
    )

    await run(() =>
      latest.activateEntry({ name: 'notes.txt', isDirectory: false, isSymlink: false })
    )

    expect(toastErrorMock).toHaveBeenCalledWith(
      'Update Orca on hostbox to open files outside its workspaces'
    )
    expect(openHostFileMock).not.toHaveBeenCalled()
  })

  it('stays on the current folder when a folder cannot be opened', async () => {
    await render({ active: true })
    fetchListingMock.mockRejectedValueOnce(new Error('EACCES: permission denied'))

    await run(() => latest.navigate('/root'))

    expect(latest.error).toBeNull()
    expect(latest.loading).toBe(false)
    expect(latest.listing?.resolvedPath).toBe('/home/allen/codes')
    expect(toastErrorMock).toHaveBeenCalledTimes(1)
    await run(() => latest.navigateUp())
    expect(latest.listing?.resolvedPath).toBe('/home/allen')
    expect(fetchListingMock, 'navigateUp lists the parent folder').toHaveBeenLastCalledWith(
      local,
      '/home/allen',
      unfiltered,
      undefined
    )
  })

  it('shows a full error only when the first Host listing fails', async () => {
    fetchListingMock.mockRejectedValueOnce(new Error('connection lost'))

    await render({ active: true })

    expect(latest.listing).toBeNull()
    expect(latest.error).toMatch(/connection lost/)
  })

  it('keeps the spinner hidden for fast listings and shows it for slow ones', async () => {
    vi.useFakeTimers()
    try {
      await render({ active: true })
      fetchListingMock.mockImplementationOnce(() => new Promise<HostDirectoryListing>(() => {}))

      await run(() => latest.navigate('/slow'))
      expect(latest.loading).toBe(true)
      expect(latest.showLoading).toBe(false)

      await act(async () => {
        vi.advanceTimersByTime(250)
      })
      expect(latest.showLoading).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a shown spinner visible for the minimum hold after the listing lands', async () => {
    vi.useFakeTimers()
    try {
      await render({ active: true })
      let resolveListing: (listing: HostDirectoryListing) => void = () => {}
      fetchListingMock.mockImplementationOnce(
        () => new Promise<HostDirectoryListing>((resolve) => (resolveListing = resolve))
      )

      await run(() => latest.navigate('/slow'))
      await act(async () => {
        vi.advanceTimersByTime(250)
      })
      expect(latest.showLoading).toBe(true)

      await act(async () => {
        resolveListing(listingFor('/slow'))
      })
      expect(latest.loading).toBe(false)
      expect(latest.showLoading).toBe(true)

      await act(async () => {
        vi.advanceTimersByTime(400)
      })
      expect(latest.showLoading).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  describe('paged listings', () => {
    const runtime: HostBrowseSource = {
      kind: 'runtime',
      environmentId: 'env-1',
      executionHostId: 'ssh:box'
    }
    const entry = (name: string) => ({ name, isDirectory: false, isSymlink: false })
    const page = (names: string[], hasMore: boolean): HostDirectoryListing => ({
      resolvedPath: '/big',
      entries: names.map(entry),
      pathFlavor: 'posix',
      total: 5,
      hasMore
    })
    const names = () => latest.listing?.entries.map((e) => e.name)

    it('drops a next page that lands after the user navigated away', async () => {
      await render({ active: true, source: runtime })
      fetchListingMock.mockResolvedValueOnce(page(['a', 'b'], true))
      await run(() => latest.navigate('/big'))
      const more = Promise.withResolvers<HostDirectoryListing>()
      fetchListingMock.mockImplementationOnce(() => more.promise)

      await run(() => latest.loadMore())
      expect(fetchListingMock).toHaveBeenLastCalledWith(
        runtime,
        '/big',
        unfiltered,
        page(['a', 'b'], true)
      )
      await run(() => latest.navigate('/elsewhere'))
      await run(() => more.resolve(page(['a', 'b', 'c', 'd'], true)))

      expect(latest.listing?.resolvedPath).toBe('/elsewhere')
    })

    it('drops a pending page and filter request when Host mode is left, even on the next visit', async () => {
      vi.useFakeTimers()
      try {
        await render({ active: true, source: runtime })
        fetchListingMock.mockResolvedValueOnce(page(['a', 'b'], true))
        await run(() => latest.navigate('/big'))
        const more = Promise.withResolvers<HostDirectoryListing>()
        fetchListingMock.mockImplementationOnce(() => more.promise)
        await run(() => latest.loadMore())
        await render({ active: true, source: runtime, query: 'x' })
        const calls = fetchListingMock.mock.calls.length

        await render({ active: false, source: runtime })
        await act(async () => {
          vi.advanceTimersByTime(1000)
        })
        expect(fetchListingMock.mock.calls.length, 'no filter request after leaving').toBe(calls)
        await render({ active: true, visit: '2', source: runtime })
        await run(() => more.resolve(page(['a', 'b', 'c', 'd'], true)))

        expect(latest.listing?.resolvedPath).toBe('/home/allen/codes')
      } finally {
        vi.useRealTimers()
      }
    })

    it('asks the host to filter a partial listing once typing pauses, keeping only the latest answer', async () => {
      vi.useFakeTimers()
      try {
        await render({ active: true, source: runtime })
        fetchListingMock.mockResolvedValueOnce(page(['a', 'b'], true))
        await run(() => latest.navigate('/big'))
        const stale = Promise.withResolvers<HostDirectoryListing>()
        fetchListingMock.mockImplementationOnce(() => stale.promise)

        await render({ active: true, source: runtime, query: 'x' })
        await act(async () => {
          vi.advanceTimersByTime(300)
        })
        expect(fetchListingMock).toHaveBeenLastCalledWith(
          runtime,
          '/big',
          { query: 'x', showDotfiles: true },
          undefined
        )
        fetchListingMock.mockResolvedValueOnce(page(['xy'], false))
        await render({ active: true, source: runtime, query: 'xy' })
        await act(async () => {
          vi.advanceTimersByTime(300)
        })
        await run(() => stale.resolve(page(['x1', 'x2'], true)))

        expect(names()).toEqual(['xy'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('filters a whole folder locally without asking the host again', async () => {
      vi.useFakeTimers()
      try {
        await render({ active: true, source: runtime })
        // Why: a host that predates paging ignores the page request and sends every entry.
        fetchListingMock.mockResolvedValueOnce({ ...page(['a', 'b'], false), hasMore: undefined })
        await run(() => latest.navigate('/big'))
        const calls = fetchListingMock.mock.calls.length

        await render({ active: true, source: runtime, query: 'b' })
        await act(async () => {
          vi.advanceTimersByTime(1000)
        })

        expect(fetchListingMock.mock.calls.length).toBe(calls)
      } finally {
        vi.useRealTimers()
      }
    })
  })
})

describe('useFileExplorerHostBrowser filter refetch and page loads', () => {
  const remote: HostBrowseSource = {
    kind: 'runtime',
    environmentId: 'env-1',
    executionHostId: 'ssh:box'
  }
  const at = (path: string, names: string[], hasMore: boolean): HostDirectoryListing => ({
    resolvedPath: path,
    entries: names.map((name) => ({ name, isDirectory: name.startsWith('d'), isSymlink: false })),
    pathFlavor: 'posix',
    total: 5,
    hasMore
  })
  const debounce = () =>
    act(async () => {
      vi.advanceTimersByTime(300)
      await flush()
    })

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps a folder opened before the filter debounce fires', async () => {
    await render({ active: true, source: remote })
    fetchListingMock.mockResolvedValueOnce(at('/big', ['dsrc', 'b'], true))
    await run(() => latest.navigate('/big'))
    await render({ active: true, source: remote, query: 'd' })
    const slow = Promise.withResolvers<HostDirectoryListing>()
    fetchListingMock.mockImplementationOnce(() => slow.promise)
    resolveEntryMock.mockResolvedValueOnce({
      kind: 'directory',
      realPath: '/big/dsrc',
      workspaceRelativePath: null
    })

    await run(() => latest.activateEntry({ name: 'dsrc', isDirectory: true, isSymlink: false }))
    await debounce()
    await run(() => slow.resolve(at('/big/dsrc', ['inner'], false)))

    expect(fetchListingMock.mock.calls.map((call) => call[1])).toEqual([
      '/home/allen/codes',
      '/big',
      '/big/dsrc'
    ])
    expect(latest.listing?.resolvedPath).toBe('/big/dsrc')
  })

  it('lists an entered folder once, unfiltered, when entering it clears the filter', async () => {
    await render({ active: true, source: remote, query: 'd' })
    fetchListingMock.mockResolvedValueOnce(at('/big', ['dsrc'], true))
    await run(() => latest.navigate('/big'))
    fetchListingMock.mockImplementation(async (_source: unknown, path: string) =>
      at(path, ['inner'], false)
    )

    await run(() => latest.navigate('/big/dsrc'))
    // Why: useFileExplorerHostMode clears the filter once another folder's listing shows.
    await render({ active: true, source: remote, query: '' })
    await debounce()

    expect(fetchListingMock.mock.calls.slice(2).map((call) => [call[1], call[2].query])).toEqual([
      ['/big/dsrc', '']
    ])
  })

  it('keeps the parent opened right after clearing a host-side filter', async () => {
    await render({ active: true, source: remote, query: 'x' })
    fetchListingMock.mockResolvedValueOnce(at('/a/b', ['x1'], false))
    await run(() => latest.navigate('/a/b'))
    await render({ active: true, source: remote, query: '' })
    const slow = Promise.withResolvers<HostDirectoryListing>()
    fetchListingMock.mockImplementationOnce(() => slow.promise)

    await run(() => latest.navigateUp())
    await debounce()
    await run(() => slow.resolve(at('/a', ['db'], false)))

    expect(latest.listing?.resolvedPath).toBe('/a')
  })

  it('still opens a file whose click resolves across a filter refetch', async () => {
    await render({ active: true, source: remote })
    fetchListingMock.mockResolvedValueOnce(at('/big', ['readme', 'b'], true))
    await run(() => latest.navigate('/big'))
    const click = Promise.withResolvers<unknown>()
    resolveEntryMock.mockImplementationOnce(() => click.promise)

    await run(() => latest.activateEntry({ name: 'readme', isDirectory: false, isSymlink: false }))
    await render({ active: true, source: remote, query: 'read' })
    await debounce()
    await run(() =>
      click.resolve({ kind: 'file', realPath: '/big/readme', workspaceRelativePath: null })
    )

    expect(openHostFileMock).toHaveBeenCalledTimes(1)
  })

  it('keeps the Parent row while a page loads and names a failed page as such', async () => {
    await render({ active: true, source: remote })
    fetchListingMock.mockResolvedValueOnce(at('/big', ['a', 'b'], true))
    await run(() => latest.navigate('/big'))
    const more = Promise.withResolvers<HostDirectoryListing>()
    fetchListingMock.mockImplementationOnce(() => more.promise)

    await run(() => latest.loadMore())
    expect(latest.loading).toBe(true)
    expect(latest.canNavigateUp).toBe(true)
    await run(() => more.reject(new Error('link lost')))

    expect(latest.listing?.entries.map((e) => e.name)).toEqual(['a', 'b'])
    expect(toastErrorMock).toHaveBeenCalledWith('Could not load entries of this folder: link lost')
  })
})
