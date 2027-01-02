import type { IBufferLine } from '@xterm/xterm'
import { beforeEach, expect, it, vi } from 'vitest'
import { openFilePathLinkAtBufferPosition } from './terminal-file-link-hit-testing'
import { openDetectedFilePath } from './terminal-file-open-routing'
import {
  readTerminalPathExistence,
  writeTerminalPathExistence,
  type TerminalPathExistsCache
} from './terminal-path-exists-cache'
import { findTableCellFileLinksOnRow } from './terminal-table-cell-file-links'

vi.mock('./terminal-file-open-routing', () => ({ openDetectedFilePath: vi.fn() }))

function bufferOf(rows: string[]) {
  const lines = rows.map((text): IBufferLine => ({
    isWrapped: false,
    length: text.length,
    getCell: () => undefined,
    translateToString: (_trimRight, start = 0, end = text.length) => text.slice(start, end)
  }))
  return { getLine: (y: number): IBufferLine | undefined => lines[y] }
}

const table = bufferOf([
  '│ docs/reports/generated-weekly-summary-of-open │ Items still open after review  │',
  '│ -items.md (draft)                             │ and their current owners       │'
])
const joinedPath = 'docs/reports/generated-weekly-summary-of-open-items.md'

const pathsOnRow = (buffer: ReturnType<typeof bufferOf>, y: number) =>
  findTableCellFileLinksOnRow(buffer, y, false).map(({ parsed, range }) => [
    parsed.pathText,
    range.start.x,
    range.end.x
  ])

beforeEach(() => vi.clearAllMocks())

it('joins a wrapped path from each of its rows, on its own cells only', () => {
  expect(pathsOnRow(table, 1)).toEqual([[joinedPath, 3, 47]])
  expect(pathsOnRow(table, 2)).toEqual([[joinedPath, 3, 11]])
})

it('keeps both readings of a wrapped file URI that ends in an ideographic full stop', () => {
  const wrapped = bufferOf(['│ file:///demo/re │ x │', '│ port.md。        │ y │'])
  expect(pathsOnRow(wrapped, 1).map(([path]) => path)).toEqual([
    '/demo/report.md',
    '/demo/report.md。'
  ])
})

it('keeps a listed folder and the file below it apart', () => {
  const listing = bufferOf(['│ src/components/ │ UI parts │', '│ README.md       │ Overview │'])
  expect(pathsOnRow(listing, 1)).toEqual([])
  expect(pathsOnRow(listing, 2)).toEqual([])
})

it('joins at most five rows', () => {
  const wrapped = (rows: number) =>
    bufferOf(['│ docs/aaa │ x │', ...Array(rows - 2).fill('│ aaaaaaaa │ x │'), '│ a.md     │ x │'])
  expect(pathsOnRow(wrapped(5), 1)).toHaveLength(1)
  expect(pathsOnRow(wrapped(5), 5)).toHaveLength(1)
  expect(pathsOnRow(wrapped(6), 3)).toEqual([])
})

it('opens the joined path only once its file is confirmed', async () => {
  const pathExistsCache: TerminalPathExistsCache = new Map()
  const click = (y: number): boolean =>
    openFilePathLinkAtBufferPosition(table, { x: 6, y }, 90, {
      startupCwd: '/repo',
      worktreeId: 'wt',
      worktreePath: '/repo',
      pathExistsCache
    })
  const opened = () => vi.mocked(openDetectedFilePath).mock.calls.map(([path]) => path)

  await new Promise<void>((resolve) => {
    vi.mocked(openDetectedFilePath).mockImplementationOnce(() => resolve())
    click(1)
  })
  expect(opened()).toEqual(['/repo/docs/reports/generated-weekly-summary-of-open'])

  writeTerminalPathExistence(pathExistsCache, `active\0/repo/${joinedPath}`, true)
  vi.clearAllMocks()
  click(1)
  click(2)
  expect(opened()).toEqual([`/repo/${joinedPath}`, `/repo/${joinedPath}`])
})

it('probes an unhovered cold-click on a trailing prose mark of a file URI', async () => {
  const uriRow = bufferOf(['file:///demo/report.md。'])
  const pathsExist = vi.fn(async (paths: string[]) => paths.map((p) => p === '/demo/report.md。'))
  vi.stubGlobal('window', { api: { shell: { pathsExist } } })
  try {
    const existingCache: TerminalPathExistsCache = new Map()
    expect(
      openFilePathLinkAtBufferPosition(uriRow, { x: 23, y: 1 }, 60, {
        startupCwd: '/repo',
        worktreeId: '',
        worktreePath: '/repo',
        runtimeEnvironmentId: null,
        pathExistsCache: existingCache
      })
    ).toBe(true)
    await vi.waitFor(() => expect(openDetectedFilePath).toHaveBeenCalledTimes(1))
    expect(vi.mocked(openDetectedFilePath).mock.calls.map(([path]) => path)).toEqual([
      '/demo/report.md。'
    ])

    vi.clearAllMocks()
    pathsExist.mockImplementation(async (paths: string[]) => paths.map(() => false))
    const missingCache: TerminalPathExistsCache = new Map()
    const onOpenFailure = vi.fn()
    expect(
      openFilePathLinkAtBufferPosition(uriRow, { x: 23, y: 1 }, 60, {
        startupCwd: '/repo',
        worktreeId: '',
        worktreePath: '/repo',
        runtimeEnvironmentId: null,
        pathExistsCache: missingCache,
        onOpenFailure
      })
    ).toBe(true)
    await vi.waitFor(() =>
      expect(readTerminalPathExistence(missingCache, 'active\0/demo/report.md。')).toBe(false)
    )
    expect(pathsExist).toHaveBeenCalledWith(['/demo/report.md。'])
    expect(openDetectedFilePath).not.toHaveBeenCalled()
    expect(onOpenFailure).not.toHaveBeenCalled()
    expect(
      openFilePathLinkAtBufferPosition(uriRow, { x: 23, y: 1 }, 60, {
        startupCwd: '/repo',
        worktreeId: '',
        worktreePath: '/repo',
        runtimeEnvironmentId: null,
        pathExistsCache: missingCache,
        onOpenFailure
      })
    ).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})
