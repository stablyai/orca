import { describe, expect, it } from 'vitest'
import { parseWorktreeIncludeFile } from './worktree-include-file'

describe('parseWorktreeIncludeFile', () => {
  it('keeps a literal backslash in a POSIX repo entry', () => {
    expect(parseWorktreeIncludeFile('.env\nsecrets\\prod.env\n', '/work/repo')).toEqual([
      '.env',
      'secrets\\prod.env'
    ])
  })

  it('folds backslashes for a Windows-spelled repo root', () => {
    const content = 'secrets\\prod.env\n# comment\n./config\\local.json\n'
    expect(parseWorktreeIncludeFile(content, 'C:\\work\\repo')).toEqual([
      'secrets/prod.env',
      'config/local.json'
    ])
  })
})
