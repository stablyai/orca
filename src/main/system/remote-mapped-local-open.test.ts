import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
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
})
