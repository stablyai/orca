import { expect, it } from 'vitest'
import { listedPathMatches, type DirectoryCache } from './file-tree'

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
