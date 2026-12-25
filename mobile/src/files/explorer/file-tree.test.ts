import { expect, it } from 'vitest'
import { listedPathMatches } from './file-search-rows'
import { flattenDirectoryCache, nextCompactFolderPaths, type DirectoryCache } from './file-tree'

it('finds the original decomposed path with composed and ASCII queries', () => {
  const cache: DirectoryCache = {
    '': { entries: [{ name: 'docs', isDirectory: true }] },
    docs: { entries: [{ name: 'Cafe\u0301-\u1100\u1161.txt', isDirectory: false }] }
  }

  expect(
    [' CAFÉ ', '가', 'cafe'].map((query) => listedPathMatches(cache, query, 1, new Set()))
  ).toEqual([
    ['docs/Cafe\u0301-\u1100\u1161.txt'],
    ['docs/Cafe\u0301-\u1100\u1161.txt'],
    ['docs/Cafe\u0301-\u1100\u1161.txt']
  ])
})

it('never auto-opens through a directory symlink, even after resolving its target', () => {
  const cache: DirectoryCache = {
    '': { entries: [{ name: 'src', isDirectory: true }] },
    src: { entries: [{ name: 'lib', isDirectory: true }] },
    'src/lib': { entries: [{ name: 'link', isDirectory: true, isSymlink: true }] },
    'src/lib/link': { entries: [{ name: 'src', isDirectory: true }] }
  }
  const expanded = new Set(['src', 'src/lib/link'])
  const rows = flattenDirectoryCache(cache, expanded, true)

  expect(nextCompactFolderPaths(rows, expanded)).toEqual(['src/lib'])
})
