import { expect, it } from 'vitest'
import { fetchExistingBrowseListing } from './remote-file-browser-existing-path'

const listing = { resolvedPath: '/resolved', entries: [], pathFlavor: 'posix' as const }

it.each([
  ['~/orca/projects', ['~/orca/projects', '~/orca', '~']],
  ['~\\orca\\projects', ['~\\orca\\projects', '~\\orca', '~']],
  ['D:\\work\\app', ['D:\\work\\app', 'D:\\work', 'D:\\', '/', '~']],
  ['/a/b/c/d/e', ['/a/b/c/d/e', '/a/b/c/d', '/a/b/c', '/a/b', '~']]
])('walks a missing %s to home in a bounded number of requests', async (dirPath, expected) => {
  const requested: string[] = []
  const result = await fetchExistingBrowseListing(dirPath, async (path) => {
    requested.push(path)
    if (path !== '~') {
      throw new Error(`ENOENT: no such file or directory, stat '${path}'`)
    }
    return listing
  })
  expect(requested).toEqual(expected)
  expect(result).toEqual({ listing, listedPath: '~' })
})

it.each([
  ['\\\\studio\\art\\design\\deleted', '\\\\studio\\art\\design'],
  ['//studio/art/deleted', '//studio/art/']
])('recovers the nearest Windows network folder for %s', async (initial, parent) => {
  const { listedPath } = await fetchExistingBrowseListing(initial, async (path) => {
    if (path !== parent && path !== '~') {
      throw new Error('Cannot find path')
    }
    return { ...listing, pathFlavor: 'win32' }
  })
  expect(listedPath).toBe(parent)
})

it('reports a locked folder instead of opening its parent', async () => {
  const denied = new Error("sh: 1: cd: can't cd to /srv/locked")
  await expect(
    fetchExistingBrowseListing('/srv/locked', async (path) => {
      if (path === '/srv/locked') {
        throw denied
      }
      return listing
    })
  ).rejects.toBe(denied)
})
