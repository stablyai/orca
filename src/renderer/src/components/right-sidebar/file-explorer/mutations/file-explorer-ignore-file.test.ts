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

  it('escapes glob characters and a leading comment or negation marker', () => {
    expect(gitStyleIgnorePattern({ relativePath: 'app/[id]', isDirectory: true })).toBe(
      'app/\\[id]/'
    )
    expect(gitStyleIgnorePattern({ relativePath: 'what?*.txt', isDirectory: false })).toBe(
      'what\\?\\*.txt'
    )
    expect(gitStyleIgnorePattern({ relativePath: '#notes', isDirectory: false })).toBe('\\#notes')
    expect(gitStyleIgnorePattern({ relativePath: '!keep', isDirectory: true })).toBe('\\!keep/')
  })

  it('appends only the missing patterns after a newline and reports already-listed ones', () => {
    expect(appendIgnorePatterns('node_modules\ndist', ['dist/', 'build/', 'build/'])).toEqual({
      content: 'node_modules\ndist\nbuild/\n',
      added: ['build/']
    })
    expect(appendIgnorePatterns('', ['out/'])).toEqual({ content: 'out/\n', added: ['out/'] })
    expect(appendIgnorePatterns('out/  \r\n', ['out/'])).toEqual({
      content: 'out/  \r\n',
      added: []
    })
  })

  it('does not treat a pattern with leading spaces or a later negation as listed', () => {
    expect(appendIgnorePatterns('  out/\n', ['out/']).added).toEqual(['out/'])
    expect(appendIgnorePatterns('debug.log\n!debug.log\n', ['debug.log']).added).toEqual([
      'debug.log'
    ])
    expect(appendIgnorePatterns('!debug.log\ndebug.log\n', ['debug.log']).added).toEqual([])
  })
})
