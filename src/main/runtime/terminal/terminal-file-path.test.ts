import { describe, expect, it } from 'vitest'
import { resolveTerminalAbsolutePath } from './terminal-file-path'

describe('resolveTerminalAbsolutePath', () => {
  it.each([
    ['C:reports/a.txt', 'C:\\workspace', 'C:\\workspace', 'C:/workspace/reports/a.txt'],
    ['c:..\\notes.md', 'C:\\workspace\\app', 'C:\\workspace', 'C:/workspace/notes.md'],
    ['D:reports/a.txt', 'C:\\workspace', 'C:\\workspace', null],
    ['C:reports/a.txt', '\\\\nas\\share\\repo', '\\\\nas\\share\\repo', null],
    [
      'a:b.txt',
      '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo',
      '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo',
      '//wsl.localhost/Ubuntu/home/u/repo/a:b.txt'
    ],
    ['C:reports/a.txt', '/c/workspace', 'C:\\workspace', 'C:/workspace/reports/a.txt'],
    ['D:reports/a.txt', '/c/workspace', 'C:\\workspace', null],
    ['a:b.txt', '/home/u/workspace', '/home/u/workspace', '/home/u/workspace/a:b.txt'],
    ['D:/reports/a.txt', 'C:\\workspace', 'C:\\workspace', 'D:/reports/a.txt']
  ])('resolves %s against %s (worktree %s)', (expanded, base, worktreePath, expected) => {
    expect(resolveTerminalAbsolutePath({ base, expanded, worktreePath })).toBe(expected)
  })
})
