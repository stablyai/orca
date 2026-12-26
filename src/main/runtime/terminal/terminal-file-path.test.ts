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

  it.each([
    ['/D:/repo/docs/a.html', 'C:\\repo', 'D:/repo/docs/a.html'],
    ['/C:/repo/a.md', '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo', 'C:/repo/a.md'],
    ['/C:/repo/a.md', '/home/u/repo', '/C:/repo/a.md'],
    ['//home/u/repo/a.html', '/home/u/repo', '/home/u/repo/a.html'],
    ['//nas/share/a.html', 'C:\\repo', '//nas/share/a.html'],
    ['\\\\nas\\share\\a.html', 'C:\\repo', '\\\\nas\\share\\a.html']
  ])('reads extra leading slashes in %s as the host of %s does', (expanded, root, expected) => {
    for (const connectionId of [undefined, 'ssh-1']) {
      expect(
        resolveTerminalAbsolutePath({ base: root, expanded, worktreePath: root, connectionId })
      ).toBe(expected)
    }
  })
})
