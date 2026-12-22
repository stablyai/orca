import { describe, expect, it } from 'vitest'
import {
  appendIgnorePatterns,
  findIgnoreGitRoot,
  gitStyleIgnorePattern,
  ignoreFileGitRoots
} from './file-explorer-ignore-file'

describe('ignore file patterns', () => {
  it('builds root-relative patterns with a trailing slash for folders', () => {
    expect(gitStyleIgnorePattern({ relativePath: 'src\\generated', isDirectory: true })).toBe(
      '/src/generated/'
    )
    expect(gitStyleIgnorePattern({ relativePath: 'src/app.log', isDirectory: false })).toBe(
      '/src/app.log'
    )
  })

  it('anchors root-level entries so nested names with the same name stay tracked', () => {
    expect(gitStyleIgnorePattern({ relativePath: 'dist', isDirectory: true })).toBe('/dist/')
    expect(gitStyleIgnorePattern({ relativePath: '.env', isDirectory: false })).toBe('/.env')
  })

  it('refuses names that would split into several ignore lines', () => {
    expect(gitStyleIgnorePattern({ relativePath: 'a\nb', isDirectory: false })).toBeNull()
    expect(gitStyleIgnorePattern({ relativePath: 'src/a\r', isDirectory: true })).toBeNull()
  })

  it('escapes glob characters and keeps a leading comment or negation marker literal', () => {
    expect(gitStyleIgnorePattern({ relativePath: 'app/[id]', isDirectory: true })).toBe(
      '/app/\\[id]/'
    )
    expect(gitStyleIgnorePattern({ relativePath: 'what?*.txt', isDirectory: false })).toBe(
      '/what\\?\\*.txt'
    )
    expect(gitStyleIgnorePattern({ relativePath: '#notes', isDirectory: false })).toBe('/#notes')
    expect(gitStyleIgnorePattern({ relativePath: '!keep', isDirectory: true })).toBe('/!keep/')
    expect(gitStyleIgnorePattern({ relativePath: '#notes/a.txt', isDirectory: false })).toBe(
      '/#notes/a.txt'
    )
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

  it('treats anchored and unanchored forms of the same root entry as listed', () => {
    for (const listed of ['dist', 'dist/', '/dist', '/dist/']) {
      expect(appendIgnorePatterns(`${listed}\n`, ['/dist/']).added).toEqual([])
    }
    expect(appendIgnorePatterns('/src/gen/\n', ['src/gen/']).added).toEqual([])
    expect(appendIgnorePatterns('/dist/\n', ['/dist.log']).added).toEqual(['/dist.log'])
    expect(appendIgnorePatterns('/dist/\n!dist/\n', ['/dist/']).added).toEqual(['/dist/'])
  })

  it('does not treat a pattern with leading spaces or a later negation as listed', () => {
    expect(appendIgnorePatterns('  out/\n', ['out/']).added).toEqual(['out/'])
    expect(appendIgnorePatterns('debug.log\n!debug.log\n', ['debug.log']).added).toEqual([
      'debug.log'
    ])
    expect(appendIgnorePatterns('!debug.log\ndebug.log\n', ['debug.log']).added).toEqual([])
  })

  it('lists the Git checkouts of a workspace, none for a plain folder', () => {
    const members = [
      { kind: 'git' as const, checkoutPath: '/task/app' },
      { kind: 'folder' as const, checkoutPath: '/task/docs' }
    ]
    expect(ignoreFileGitRoots({ path: '/repo' }, { kind: 'git' })).toEqual(['/repo'])
    expect(ignoreFileGitRoots({ path: '/folder' }, { kind: 'folder' })).toEqual([])
    expect(
      ignoreFileGitRoots({ path: '/task', taskFolderMembers: members }, { kind: 'folder' })
    ).toEqual(['/task/app'])
  })

  it('rebases a path onto the innermost checkout that contains it', () => {
    const roots = ['/task/app', '/task/app/vendor/lib', 'C:\\task\\api']
    expect(findIgnoreGitRoot('/task/app/src/a.ts', roots)).toEqual({
      root: '/task/app',
      relativePath: 'src/a.ts'
    })
    expect(findIgnoreGitRoot('/task/app/vendor/lib/dist', roots)).toEqual({
      root: '/task/app/vendor/lib',
      relativePath: 'dist'
    })
    expect(findIgnoreGitRoot('C:\\task\\api\\out', roots)).toEqual({
      root: 'C:\\task\\api',
      relativePath: 'out'
    })
    expect(findIgnoreGitRoot('/task/notes.md', roots)).toBeNull()
    expect(findIgnoreGitRoot('/task/app', roots)).toBeNull()
    expect(findIgnoreGitRoot('/task/application/x', roots)).toBeNull()
  })
})
