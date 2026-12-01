import { describe, expect, it } from 'vitest'
import { appendIgnorePatterns, gitStyleIgnorePattern } from './file-explorer-ignore-file'

describe('ignore file patterns', () => {
  it('builds worktree-relative patterns with a trailing slash for folders', () => {
    expect(gitStyleIgnorePattern({ relativePath: 'src\\generated', isDirectory: true })).toBe(
      'src/generated/'
    )
    expect(gitStyleIgnorePattern({ relativePath: 'src/app.log', isDirectory: false })).toBe(
      'src/app.log'
    )
  })

  it('appends only the missing patterns after a newline and reports already-listed ones', () => {
    expect(appendIgnorePatterns('node_modules\ndist', ['dist/', 'build/', 'build/'])).toEqual({
      content: 'node_modules\ndist\nbuild/\n',
      added: ['build/']
    })
    expect(appendIgnorePatterns('', ['out/'])).toEqual({ content: 'out/\n', added: ['out/'] })
    expect(appendIgnorePatterns('  out/  \r\n', ['out/'])).toEqual({
      content: '  out/  \r\n',
      added: []
    })
  })
})
