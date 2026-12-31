import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemotePathMapping } from '#shared/file-access/remote-path-mapping'
import { LINUX_OPEN_PATH_UNCONFIRMED_MESSAGE } from '../system-default-open-path'
import {
  openRemoteMappedLocalPath,
  type RemoteMappedLocalOpenPort
} from './remote-mapped-local-open'

const WIN_HOST = 'runtime:win-desktop' as const

let tempRoot = ''
let mappedDir = ''
let outsideDir = ''
let siblingPrefixDir = ''

function createPort(
  mappings: readonly RemotePathMapping[] | undefined,
  overrides: Partial<RemoteMappedLocalOpenPort> = {}
): RemoteMappedLocalOpenPort {
  return {
    getRemotePathMappings: () => mappings,
    permitNetworkPaths: async (paths) => paths.map(() => true),
    inspectFile: async () => 'open',
    ...overrides
  }
}

beforeEach(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), 'orca-remote-map-'))
  mappedDir = join(tempRoot, 'sync')
  outsideDir = join(tempRoot, 'outside')
  siblingPrefixDir = join(tempRoot, 'sync-secret')
  await mkdir(join(mappedDir, 'project'), { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  await mkdir(siblingPrefixDir, { recursive: true })
})

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe('openRemoteMappedLocalPath', () => {
  it('opens an existing mapped local file cleanly via the local opener', async () => {
    const localFile = join(mappedDir, 'project', 'report.txt')
    await writeFile(localFile, 'quarterly notes\n')
    const openInDefaultApp = vi.fn(async () => '')
    const showInFolder = vi.fn()
    const port = createPort([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])

    const result = await openRemoteMappedLocalPath(
      port,
      {
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\project\\report.txt',
        mode: 'open'
      },
      {
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder
      }
    )

    expect(result).toEqual({ status: 'opened', localPath: localFile })
    expect(openInDefaultApp).toHaveBeenCalledTimes(1)
    expect(showInFolder).not.toHaveBeenCalled()
  })

  it('distinguishes an unconfirmed Linux xdg-open launch from a definitive launch failure', async () => {
    const localFile = join(mappedDir, 'project', 'report.txt')
    await writeFile(localFile, 'quarterly notes\n')
    const port = createPort([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])

    const unconfirmed = await openRemoteMappedLocalPath(
      port,
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\project\\report.txt', mode: 'open' },
      {
        openInDefaultApp: async () => LINUX_OPEN_PATH_UNCONFIRMED_MESSAGE,
        openInCodeEditor: async () => false,
        showInFolder: vi.fn()
      }
    )
    expect(unconfirmed).toEqual({ status: 'unconfirmed', localPath: localFile })

    const failed = await openRemoteMappedLocalPath(
      port,
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\project\\report.txt', mode: 'open' },
      {
        openInDefaultApp: async () => 'The system default application could not open this path.',
        openInCodeEditor: async () => false,
        showInFolder: vi.fn()
      }
    )
    expect(failed).toEqual({ status: 'failed', localPath: localFile })
  })

  it('returns not-found cleanly when the mapped local copy does not exist', async () => {
    const openInDefaultApp = vi.fn(async () => '')
    const showInFolder = vi.fn()
    const port = createPort([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])

    const result = await openRemoteMappedLocalPath(
      port,
      {
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\project\\not-synced-yet.docx',
        mode: 'open'
      },
      {
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder
      }
    )

    expect(result).toEqual({
      status: 'not-found',
      localPath: join(mappedDir, 'project', 'not-synced-yet.docx')
    })
    expect(openInDefaultApp).not.toHaveBeenCalled()
    expect(showInFolder).not.toHaveBeenCalled()
  })

  it('rejects unconfigured paths, wrong hosts, local host, and traversal on main process', async () => {
    const localFile = join(mappedDir, 'project', 'report.txt')
    await writeFile(localFile, 'hello\n')
    const openInDefaultApp = vi.fn(async () => '')
    const showInFolder = vi.fn()
    const port = createPort([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])
    const deps = {
      openInDefaultApp,
      openInCodeEditor: async () => false,
      showInFolder
    }

    await expect(
      openRemoteMappedLocalPath(
        port,
        {
          hostId: WIN_HOST,
          remotePath: 'C:\\Windows\\System32\\drivers\\etc\\hosts',
          mode: 'open'
        },
        deps
      )
    ).resolves.toEqual({ status: 'unmapped' })

    await expect(
      openRemoteMappedLocalPath(
        port,
        {
          hostId: 'runtime:other-host',
          remotePath: 'G:\\My Drive\\project\\report.txt',
          mode: 'open'
        },
        deps
      )
    ).resolves.toEqual({ status: 'unmapped' })

    await expect(
      openRemoteMappedLocalPath(
        port,
        { hostId: 'local', remotePath: 'G:\\My Drive\\project\\report.txt', mode: 'open' },
        deps
      )
    ).resolves.toEqual({ status: 'unmapped' })

    await expect(
      openRemoteMappedLocalPath(
        port,
        {
          hostId: WIN_HOST,
          remotePath: 'G:\\My Drive\\..\\outside\\secret.txt',
          mode: 'open'
        },
        deps
      )
    ).resolves.toEqual({ status: 'unmapped' })

    expect(openInDefaultApp).not.toHaveBeenCalled()
    expect(showInFolder).not.toHaveBeenCalled()
  })

  it('enforces requireDefaultEnabled against saved settings', async () => {
    const localFile = join(mappedDir, 'project', 'report.txt')
    await writeFile(localFile, 'hello\n')
    const openInDefaultApp = vi.fn(async () => '')
    const portDisabled = createPort([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir,
        openLocallyByDefault: false
      }
    ])
    const deps = {
      openInDefaultApp,
      openInCodeEditor: async () => false,
      showInFolder: vi.fn()
    }

    await expect(
      openRemoteMappedLocalPath(
        portDisabled,
        {
          hostId: WIN_HOST,
          remotePath: 'G:\\My Drive\\project\\report.txt',
          mode: 'open',
          requireDefaultEnabled: true
        },
        deps
      )
    ).resolves.toEqual({ status: 'unmapped' })
    expect(openInDefaultApp).not.toHaveBeenCalled()

    const portEnabled = createPort([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir,
        openLocallyByDefault: true
      }
    ])
    await expect(
      openRemoteMappedLocalPath(
        portEnabled,
        {
          hostId: WIN_HOST,
          remotePath: 'G:\\My Drive\\project\\report.txt',
          mode: 'open',
          requireDefaultEnabled: true
        },
        deps
      )
    ).resolves.toEqual({ status: 'opened', localPath: localFile })
    expect(openInDefaultApp).toHaveBeenCalledTimes(1)
  })

  it('reveals mapped files in reveal mode and reveals launchable scripts instead of executing them', async () => {
    const localFile = join(mappedDir, 'project', 'script.sh')
    await writeFile(localFile, '#!/bin/sh\necho hi\n')
    const openInDefaultApp = vi.fn(async () => '')
    const showInFolder = vi.fn()
    const port = createPort([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])

    const revealed = await openRemoteMappedLocalPath(
      port,
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\project\\script.sh', mode: 'reveal' },
      {
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder
      }
    )
    expect(revealed).toEqual({ status: 'revealed', localPath: localFile })
    expect(showInFolder).toHaveBeenCalledTimes(1)
    expect(openInDefaultApp).not.toHaveBeenCalled()

    showInFolder.mockClear()
    const blockedLaunch = await openRemoteMappedLocalPath(
      createPort(
        [
          {
            id: 'gdrive',
            hostId: WIN_HOST,
            hostPrefix: 'G:\\My Drive',
            localPrefix: mappedDir
          }
        ],
        { inspectFile: async () => 'reveal' }
      ),
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\project\\script.sh', mode: 'open' },
      {
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder
      }
    )
    expect(blockedLaunch).toEqual({ status: 'revealed', localPath: localFile })
    expect(showInFolder).toHaveBeenCalledTimes(1)
    expect(openInDefaultApp).not.toHaveBeenCalled()
  })

  it('rejects a symlink targeting an unapproved UNC path BEFORE calling realpath or stat on the target (CWE-918)', async () => {
    for (const uncTarget of [
      '\\\\evil-host\\share\\doc.txt',
      '//evil-host/share/doc.txt',
      '\\\\?\\UNC\\evil-host\\share\\doc.txt'
    ]) {
      const realpathMock = vi.fn(async (filePath: string) => {
        if (filePath === 'C:\\Users\\me\\Sync') {
          return 'C:\\Users\\me\\Sync'
        }
        throw new Error(`Unexpected realpath call on ${filePath}`)
      })
      const statMock = vi.fn(async (filePath: string) => {
        if (filePath === 'C:\\Users\\me\\Sync') {
          return { isDirectory: () => true }
        }
        throw new Error(`Unexpected stat call on ${filePath}`)
      })
      const lstatMock = vi.fn(async (filePath: string) => ({
        isSymbolicLink: () => filePath === 'C:\\Users\\me\\Sync\\project\\evil.docx',
        isDirectory: () => filePath !== 'C:\\Users\\me\\Sync\\project\\evil.docx'
      }))
      const readlinkMock = vi.fn(async () => uncTarget)
      const openInDefaultApp = vi.fn(async () => '')
      const showInFolder = vi.fn()

      const port = createPort(
        [
          {
            id: 'gdrive',
            hostId: WIN_HOST,
            hostPrefix: 'G:\\My Drive',
            localPrefix: 'C:\\Users\\me\\Sync'
          }
        ],
        {
          permitNetworkPaths: async (paths) =>
            paths.map((p) => !p.toLowerCase().includes('evil-host'))
        }
      )

      const result = await openRemoteMappedLocalPath(
        port,
        {
          hostId: WIN_HOST,
          remotePath: 'G:\\My Drive\\project\\evil.docx',
          mode: 'open'
        },
        {
          openInDefaultApp,
          openInCodeEditor: async () => false,
          showInFolder,
          platform: 'win32',
          fsOps: {
            lstat: lstatMock,
            readlink: readlinkMock,
            realpath: realpathMock,
            stat: statMock
          }
        }
      )

      expect(result, uncTarget).toEqual({
        status: 'outside-mapping',
        localPath: 'C:\\Users\\me\\Sync\\project\\evil.docx'
      })
      expect(readlinkMock).toHaveBeenCalledWith('C:\\Users\\me\\Sync\\project\\evil.docx')
      expect(realpathMock).not.toHaveBeenCalledWith('C:\\Users\\me\\Sync\\project\\evil.docx')
      expect(realpathMock).not.toHaveBeenCalledWith(uncTarget)
      expect(statMock).not.toHaveBeenCalledWith('C:\\Users\\me\\Sync\\project\\evil.docx')
      expect(statMock).not.toHaveBeenCalledWith(uncTarget)
      expect(openInDefaultApp).not.toHaveBeenCalled()
      expect(showInFolder).not.toHaveBeenCalled()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'rejects symlinks inside localPrefix that point outside localPrefix or to a sibling prefix directory',
    async () => {
      const secretFile = join(outsideDir, 'secret.txt')
      const siblingSecret = join(siblingPrefixDir, 'keys.txt')
      await writeFile(secretFile, 'top-secret\n')
      await writeFile(siblingSecret, 'sibling-secret\n')

      const escapeLink = join(mappedDir, 'project', 'escape.txt')
      const siblingLink = join(mappedDir, 'project', 'sibling-escape.txt')
      await symlink(secretFile, escapeLink)
      await symlink(siblingSecret, siblingLink)

      const openInDefaultApp = vi.fn(async () => '')
      const showInFolder = vi.fn()
      const port = createPort([
        {
          id: 'gdrive',
          hostId: WIN_HOST,
          hostPrefix: 'G:\\My Drive',
          localPrefix: mappedDir
        }
      ])
      const deps = {
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder
      }

      await expect(
        openRemoteMappedLocalPath(
          port,
          { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\project\\escape.txt', mode: 'open' },
          deps
        )
      ).resolves.toEqual({ status: 'outside-mapping', localPath: escapeLink })

      await expect(
        openRemoteMappedLocalPath(
          port,
          {
            hostId: WIN_HOST,
            remotePath: 'G:\\My Drive\\project\\sibling-escape.txt',
            mode: 'open'
          },
          deps
        )
      ).resolves.toEqual({ status: 'outside-mapping', localPath: siblingLink })

      expect(openInDefaultApp).not.toHaveBeenCalled()
      expect(showInFolder).not.toHaveBeenCalled()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'allows symlinks inside localPrefix whose realpath remains strictly inside localPrefix',
    async () => {
      const targetFile = join(mappedDir, 'project', 'real.txt')
      const internalLink = join(mappedDir, 'alias.txt')
      await writeFile(targetFile, 'safe\n')
      await symlink(targetFile, internalLink)

      const openInDefaultApp = vi.fn(async () => '')
      const port = createPort([
        {
          id: 'gdrive',
          hostId: WIN_HOST,
          hostPrefix: 'G:\\My Drive',
          localPrefix: mappedDir
        }
      ])

      const result = await openRemoteMappedLocalPath(
        port,
        { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\alias.txt', mode: 'open' },
        {
          openInDefaultApp,
          openInCodeEditor: async () => false,
          showInFolder: vi.fn()
        }
      )

      expect(result).toEqual({ status: 'opened', localPath: internalLink })
      expect(openInDefaultApp).toHaveBeenCalledTimes(1)
    }
  )

  it('rejects a Windows symlink escaping to a case-distinct sibling directory while allowing same-inode case aliases (CWE-22)', async () => {
    const openInDefaultApp = vi.fn(async () => '')
    const showInFolder = vi.fn()
    const port = createPort([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: 'C:\\Parent\\Sync'
      }
    ])

    // Case-sensitive Windows parent: C:\Parent\Sync (ino 100) vs C:\Parent\sync (ino 200).
    const distinctSiblingResult = await openRemoteMappedLocalPath(
      port,
      {
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\escape.txt',
        mode: 'open'
      },
      {
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder,
        platform: 'win32',
        fsOps: {
          lstat: async (filePath) => ({
            isSymbolicLink: () => filePath === 'C:\\Parent\\Sync\\escape.txt'
          }),
          readlink: async () => '..\\sync\\secret.txt',
          realpath: async (filePath) => filePath,
          stat: async (filePath) => ({ isDirectory: () => filePath === 'C:\\Parent\\Sync' }),
          statBigInt: async (filePath) => {
            if (filePath === 'C:\\Parent\\Sync') {
              return { isDirectory: () => true, dev: 1n, ino: 100n }
            }
            if (filePath === 'C:\\Parent\\sync') {
              return { isDirectory: () => true, dev: 1n, ino: 200n }
            }
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
          }
        }
      }
    )

    expect(distinctSiblingResult).toEqual({
      status: 'outside-mapping',
      localPath: 'C:\\Parent\\Sync\\escape.txt'
    })
    expect(openInDefaultApp).not.toHaveBeenCalled()

    // Case-insensitive NTFS alias: C:\Parent\Sync and C:\parent\sync share (dev 1n, ino 100n).
    const sameInodeResult = await openRemoteMappedLocalPath(
      port,
      {
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\report.txt',
        mode: 'open'
      },
      {
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder,
        platform: 'win32',
        fsOps: {
          lstat: async () => ({ isSymbolicLink: () => false }),
          readlink: async () => '',
          realpath: async (filePath) =>
            filePath === 'C:\\Parent\\Sync\\report.txt' ? 'C:\\parent\\sync\\report.txt' : filePath,
          stat: async (filePath) => ({ isDirectory: () => filePath === 'C:\\Parent\\Sync' }),
          statBigInt: async () => ({ isDirectory: () => true, dev: 1n, ino: 100n })
        }
      }
    )

    expect(sameInodeResult).toEqual({
      status: 'opened',
      localPath: 'C:\\Parent\\Sync\\report.txt'
    })
    expect(openInDefaultApp).toHaveBeenCalledTimes(1)
  })

  it('returns unc-host-not-allowed without touching the filesystem when a saved UNC mapping lacks approval', async () => {
    const lstatMock = vi.fn(async () => ({ isSymbolicLink: () => false }))
    const readlinkMock = vi.fn(async () => '')
    const realpathMock = vi.fn(async (p: string) => p)
    const statMock = vi.fn(async () => ({ isDirectory: () => true }))
    const openInDefaultApp = vi.fn(async () => '')
    const showInFolder = vi.fn()
    const port = createPort(
      [
        {
          id: 'unc-sync',
          hostId: WIN_HOST,
          hostPrefix: 'G:\\My Drive',
          localPrefix: '\\\\fileserver.corp\\share\\Sync'
        }
      ],
      {
        permitNetworkPaths: async (paths) => paths.map(() => false)
      }
    )

    const result = await openRemoteMappedLocalPath(
      port,
      {
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\report.docx',
        mode: 'open'
      },
      {
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder,
        platform: 'win32',
        fsOps: {
          lstat: lstatMock,
          readlink: readlinkMock,
          realpath: realpathMock,
          stat: statMock
        }
      }
    )

    expect(result).toEqual({
      status: 'unc-host-not-allowed',
      localPath: '\\\\fileserver.corp\\share\\Sync\\report.docx',
      uncHost: 'fileserver.corp'
    })
    expect(lstatMock).not.toHaveBeenCalled()
    expect(readlinkMock).not.toHaveBeenCalled()
    expect(realpathMock).not.toHaveBeenCalled()
    expect(statMock).not.toHaveBeenCalled()
    expect(openInDefaultApp).not.toHaveBeenCalled()
    expect(showInFolder).not.toHaveBeenCalled()
  })

  it('preserves unconfirmed status for Linux HTML-fragment launches and reports failed on definitive errors', async () => {
    const localHtml = join(mappedDir, 'project', 'report.html')
    await writeFile(localHtml, '<html><body><h1 id="section">Hi</h1></body></html>\n')
    const port = createPort([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])

    const unconfirmed = await openRemoteMappedLocalPath(
      port,
      {
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\project\\report.html',
        mode: 'open',
        htmlHash: '#section'
      },
      {
        openInDefaultApp: async () => '',
        openInCodeEditor: async () => false,
        openHtmlFragment: async () => 'unconfirmed',
        showInFolder: vi.fn()
      }
    )
    expect(unconfirmed).toEqual({ status: 'unconfirmed', localPath: localHtml })

    const failed = await openRemoteMappedLocalPath(
      port,
      {
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\project\\report.html',
        mode: 'open',
        htmlHash: '#section'
      },
      {
        openInDefaultApp: async () => '',
        openInCodeEditor: async () => false,
        openHtmlFragment: async () => 'failed',
        showInFolder: vi.fn()
      }
    )
    expect(failed).toEqual({ status: 'failed', localPath: localHtml })
  })

  it.skipIf(process.platform === 'win32')(
    'resolves .. segments strictly after preceding symlink hops instead of collapsing lexically',
    async () => {
      await mkdir(join(mappedDir, 'sub', 'deep'), { recursive: true })
      const wrongRootReport = join(mappedDir, 'report.txt')
      const expectedSubReport = join(mappedDir, 'sub', 'report.txt')
      await writeFile(wrongRootReport, 'wrong root copy\n')
      await writeFile(expectedSubReport, 'correct sub copy\n')
      await symlink(join('sub', 'deep'), join(mappedDir, 'dir-link'))
      await symlink('dir-link/../report.txt', join(mappedDir, 'alias.txt'))

      const openInDefaultApp = vi.fn(async () => '')
      const port = createPort([
        {
          id: 'gdrive',
          hostId: WIN_HOST,
          hostPrefix: 'G:\\My Drive',
          localPrefix: mappedDir
        }
      ])

      const result = await openRemoteMappedLocalPath(
        port,
        { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\alias.txt', mode: 'open' },
        {
          openInDefaultApp,
          openInCodeEditor: async () => false,
          showInFolder: vi.fn()
        }
      )

      expect(result).toEqual({ status: 'opened', localPath: join(mappedDir, 'alias.txt') })
      expect(openInDefaultApp).toHaveBeenCalledWith(await realpath(expectedSubReport), undefined)
    }
  )

  it('blocks an unapproved UNC symlink hop even when followed by .. in the symlink target', async () => {
    const realpathMock = vi.fn(async (filePath: string) => {
      if (filePath === 'C:\\Users\\me\\Sync') {
        return 'C:\\Users\\me\\Sync'
      }
      throw new Error(`Unexpected realpath call on ${filePath}`)
    })
    const statMock = vi.fn(async (filePath: string) => {
      if (filePath === 'C:\\Users\\me\\Sync') {
        return { isDirectory: () => true }
      }
      throw new Error(`Unexpected stat call on ${filePath}`)
    })
    const lstatMock = vi.fn(async (filePath: string) => ({
      isSymbolicLink: () =>
        filePath === 'C:\\Users\\me\\Sync\\alias.txt' ||
        filePath === 'C:\\Users\\me\\Sync\\dir-link'
    }))
    const readlinkMock = vi.fn(async (filePath: string) =>
      filePath === 'C:\\Users\\me\\Sync\\alias.txt'
        ? 'dir-link\\..\\report.txt'
        : '\\\\evil-host\\share\\sub'
    )
    const port = createPort(
      [
        {
          id: 'gdrive',
          hostId: WIN_HOST,
          hostPrefix: 'G:\\My Drive',
          localPrefix: 'C:\\Users\\me\\Sync'
        }
      ],
      {
        permitNetworkPaths: async (paths) =>
          paths.map((p) => !p.toLowerCase().includes('evil-host'))
      }
    )

    const result = await openRemoteMappedLocalPath(
      port,
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\alias.txt', mode: 'open' },
      {
        openInDefaultApp: vi.fn(async () => ''),
        openInCodeEditor: async () => false,
        showInFolder: vi.fn(),
        platform: 'win32',
        fsOps: {
          lstat: lstatMock,
          readlink: readlinkMock,
          realpath: realpathMock,
          stat: statMock
        }
      }
    )

    expect(result).toEqual({
      status: 'outside-mapping',
      localPath: 'C:\\Users\\me\\Sync\\alias.txt'
    })
    expect(realpathMock).not.toHaveBeenCalledWith('C:\\Users\\me\\Sync\\alias.txt')
    expect(statMock).not.toHaveBeenCalledWith('C:\\Users\\me\\Sync\\alias.txt')
  })
})
