import { describe, expect, it } from 'vitest'
import { splitSearchGlobPatterns } from '../../../../../../shared/file-search/text-search-glob-patterns'
import { folderRelativePathToIncludeGlob } from './file-search-include-pattern'

describe('folderRelativePathToIncludeGlob', () => {
  it.each([
    ['logs\\daily', '/workspace', 'logs\\\\daily/**'],
    ['\\logs', '/workspace', '\\\\logs/**'],
    ['logs\\daily', 'C:\\repo', 'logs/daily/**'],
    [' reports', '/workspace', '\\ reports/**'],
    ['\u00a0reports', '/workspace', '\\\u00a0reports/**']
  ])('encodes the folder path %j under %j', (path, root, expected) => {
    expect(folderRelativePathToIncludeGlob(path, root)).toBe(expected)
    expect(splitSearchGlobPatterns(expected, 'rg')).toEqual([expected])
  })
})
