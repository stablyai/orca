import { describe, expect, it } from 'vitest'
import { fetchExistingBrowseListing } from './remote-file-browser-existing-path'

const missing = (path: string): Error =>
  Object.assign(new Error(`ENOENT: no such file or directory, stat '${path}'`), { code: 'ENOENT' })
const listing = (resolvedPath: string) => ({
  resolvedPath,
  entries: [],
  pathFlavor: 'posix' as const
})

describe('remote file browser initial folder fallback', () => {
  it('walks missing default folders up to the remote home', async () => {
    const requested: string[] = []
    const result = await fetchExistingBrowseListing('~/orca/projects', async (path) => {
      requested.push(path)
      if (path === '~/orca/projects' || path === '~/orca') {
        throw missing(path)
      }
      return listing('/home/me')
    })
    expect(requested).toEqual(['~/orca/projects', '~/orca', '~'])
    expect(result).toEqual({ listing: listing('/home/me'), fromHome: true })
  })

  it('falls back to the nearest existing parent for an absolute folder', async () => {
    const result = await fetchExistingBrowseListing('/srv/apps/new', async (path) => {
      if (path !== '/srv/apps') {
        throw missing(path)
      }
      return listing('/srv/apps')
    })
    expect(result).toEqual({ listing: listing('/srv/apps'), fromHome: false })
  })

  it('walks missing Windows home-relative folders up through backslash parents to home', async () => {
    const requested: string[] = []
    const result = await fetchExistingBrowseListing('~\\orca\\projects', async (path) => {
      requested.push(path)
      if (path === '~\\orca\\projects') {
        throw missing(path)
      }
      return { resolvedPath: 'C:\\Users\\me\\orca', entries: [], pathFlavor: 'win32' as const }
    })
    expect(requested).toEqual(['~\\orca\\projects', '~\\orca'])
    expect(result).toEqual({
      listing: { resolvedPath: 'C:\\Users\\me\\orca', entries: [], pathFlavor: 'win32' },
      fromHome: false
    })
  })

  it('walks ~\\orca to ~ and stops without falling back to /', async () => {
    const requested: string[] = []
    const rootError = missing('~\\orca')
    await expect(
      fetchExistingBrowseListing('~\\orca', async (path) => {
        requested.push(path)
        throw path === '~\\orca' ? rootError : missing(path)
      })
    ).rejects.toBe(rootError)
    expect(requested).toEqual(['~\\orca', '~'])
  })

  it('preserves a permission error instead of browsing another folder', async () => {
    const denied = new Error('EACCES: permission denied, stat /root/private')
    await expect(
      fetchExistingBrowseListing('/root/private', async () => {
        throw denied
      })
    ).rejects.toBe(denied)
  })
})
