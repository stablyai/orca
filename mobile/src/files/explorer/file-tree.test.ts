import { expect, it } from 'vitest'
import { flattenDirectoryCache, nextCompactFolderPaths, type DirectoryCache } from './file-tree'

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
