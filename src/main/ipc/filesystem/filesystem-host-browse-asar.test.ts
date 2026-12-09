import type { Dirent, Stats } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// Why: Vitest runs on plain Node, whose fs never patches *.asar; stand in for Electron's
// original-fs so these tests pin that Host browsing reads through the archive-aware helpers.
vi.mock('../../filesystem/asar-transparent-fs', () => {
  const kind = (path: string) => ({
    isDirectory: () => !path.endsWith('.asar'),
    isFile: () => path.endsWith('.asar')
  })
  return {
    realpath: async (path: string) => path,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers read only isDirectory/isFile.
    stat: async (path: string) => kind(path) as Stats,
    readdirWithFileTypes: async (path: string) => {
      if (path.endsWith('.asar')) {
        throw Object.assign(new Error(`ENOTDIR: not a directory, scandir '${path}'`), {
          code: 'ENOTDIR'
        })
      }
      return [
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: browse reads name and the is* predicates.
        { name: 'app.asar', isDirectory: () => false, isSymbolicLink: () => false } as Dirent
      ]
    }
  }
})

import { resolveHostBrowseEntry } from './filesystem-host-browse-handlers'
import { browseServerDirectory } from '../../runtime/files/server-browse/runtime-server-environment-commands'

describe('Host browsing of asar archives', () => {
  it('resolves an archive as the file it is', async () => {
    await expect(resolveHostBrowseEntry('/host/Resources/app.asar')).resolves.toMatchObject({
      kind: 'file',
      realPath: '/host/Resources/app.asar'
    })
  })

  it('lists an archive as a file and refuses to list inside it', async () => {
    const listing = await browseServerDirectory('/host/Resources')
    expect(listing.entries).toEqual([{ name: 'app.asar', isDirectory: false, isSymlink: false }])
    await expect(browseServerDirectory('/host/Resources/app.asar')).rejects.toThrow(
      'is not a directory'
    )
  })
})
