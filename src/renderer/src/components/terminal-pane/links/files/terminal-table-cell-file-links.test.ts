import type { IBufferLine } from '@xterm/xterm'
import { beforeEach, expect, it, vi } from 'vitest'
import { openFilePathLinkAtBufferPosition } from './terminal-file-link-hit-testing'
import { openDetectedFilePath } from './terminal-file-open-routing'

vi.mock('./terminal-file-open-routing', () => ({ openDetectedFilePath: vi.fn() }))

function tableBuffer(cells: string[]) {
  const width = Math.max(...cells.map((cell) => cell.length))
  const lines = cells.map((cell) => {
    const text = `│ ${cell.padEnd(width)} │ x │`
    return {
      isWrapped: false,
      length: text.length,
      getCell: () => undefined,
      translateToString: (
        _trimRight?: boolean,
        start = 0,
        end = text.length,
        outColumns?: number[]
      ) => {
        outColumns?.splice(
          0,
          Infinity,
          ...Array.from({ length: end - start + 1 }, (_, index) => start + index)
        )
        return text.slice(start, end)
      }
    } satisfies IBufferLine
  })
  return { getLine: (y: number) => lines[y] }
}

beforeEach(() => vi.clearAllMocks())

it.each([
  { cells: ['\\\\server\\share\\a.txt', 'see notes'], y: 1, opened: '//server/share/a.txt' },
  {
    cells: ['\\\\server\\share\\a.txt', '\\\\server\\share\\b.txt'],
    y: 1,
    opened: '//server/share/a.txt'
  },
  {
    cells: ['\\\\server\\share\\a.txt', '\\\\server\\share\\b.txt'],
    y: 2,
    opened: '//server/share/b.txt'
  },
  {
    cells: ['\\\\wsl.localhost\\Ubuntu\\home\\me\\a.txt', 'updated'],
    y: 1,
    opened: '//wsl.localhost/Ubuntu/home/me/a.txt'
  }
])(
  'opens the share path on the clicked row, not one glued to the next: $cells row $y',
  (example) => {
    const handled = openFilePathLinkAtBufferPosition(
      tableBuffer(example.cells),
      { x: 6, y: example.y },
      80,
      { startupCwd: 'C:\\repo', worktreeId: 'wt', worktreePath: 'C:\\repo' }
    )

    expect(handled).toBe(true)
    expect(vi.mocked(openDetectedFilePath).mock.calls.map(([path]) => path)).toEqual([
      example.opened
    ])
  }
)
