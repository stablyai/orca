import { describe, expect, it } from 'vitest'
import { extractTerminalFileLinks } from '../../../../../../shared/terminal/links/terminal-links'
import { resolveFileLinkPath } from './terminal-file-link-target'

const at = (absolutePath: string, line: number | null = null, column: number | null = null) => ({
  absolutePath,
  line,
  column
})

describe('resolveFileLinkPath', () => {
  it.each([
    ['((/E:/Users/u/p/index.html))', 'E:\\Users\\u\\p', [at('E:/Users/u/p/index.html')]],
    ['at /E:/a.js:12:5', 'E:\\Users\\u\\p', [at('E:/a.js', 12, 5)]],
    ['see /E:/ for files', 'E:\\Users\\u\\p', []]
  ])('reads %s on the host at %s', (text, cwd, expected) => {
    const host = { cwd, worktreeId: 'wt', worktreePath: cwd }
    expect(
      extractTerminalFileLinks(text, true).map((link) => resolveFileLinkPath(link, host))
    ).toEqual(expected)
  })
})
