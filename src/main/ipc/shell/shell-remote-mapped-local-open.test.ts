import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemotePathMapping } from '#shared/file-access/remote-path-mapping'
import type { ShellCorePort } from './shell-core-port'
import { openRemoteMappedLocalPath } from './shell-remote-mapped-local-open'

const WIN_HOST = 'runtime:win-desktop' as const

let tempRoot = ''
let mappedDir = ''
let outsideDir = ''
let siblingPrefixDir = ''

function createCore(mappings: readonly RemotePathMapping[] | undefined): ShellCorePort {
  return {
    getOpenInApplications: () => undefined,
    getRemotePathMappings: () => mappings,
    permitNetworkPaths: async (paths) => paths.map(() => true),
    getSshTarget: () => undefined,
    approveUncHost: () => true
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
    const core = createCore([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])

    const result = await openRemoteMappedLocalPath(
      core,
      {
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\project\\report.txt',
        mode: 'open'
      },
      {
        inspectFile: async () => 'open',
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder
      }
    )

    expect(result.status).toBe('opened')
    if (result.status === 'opened') {
      expect(result.localPath).toBe(localFile)
    }
    expect(openInDefaultApp).toHaveBeenCalledTimes(1)
    expect(showInFolder).not.toHaveBeenCalled()
  })

  it('returns not-found cleanly when the mapped local copy does not exist', async () => {
    const openInDefaultApp = vi.fn(async () => '')
    const showInFolder = vi.fn()
    const core = createCore([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])

    const result = await openRemoteMappedLocalPath(
      core,
      {
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\project\\not-synced-yet.docx',
        mode: 'open'
      },
      {
        inspectFile: async () => 'open',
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
    const core = createCore([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])
    const deps = {
      inspectFile: async () => 'open' as const,
      openInDefaultApp,
      openInCodeEditor: async () => false,
      showInFolder
    }

    await expect(
      openRemoteMappedLocalPath(
        core,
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
        core,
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
        core,
        { hostId: 'local', remotePath: 'G:\\My Drive\\project\\report.txt', mode: 'open' },
        deps
      )
    ).resolves.toEqual({ status: 'unmapped' })

    await expect(
      openRemoteMappedLocalPath(
        core,
        { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\..\\outside\\secret.txt', mode: 'open' },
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
    const coreDisabled = createCore([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir,
        openLocallyByDefault: false
      }
    ])
    const deps = {
      inspectFile: async () => 'open' as const,
      openInDefaultApp,
      openInCodeEditor: async () => false,
      showInFolder: vi.fn()
    }

    await expect(
      openRemoteMappedLocalPath(
        coreDisabled,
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

    const coreEnabled = createCore([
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
        coreEnabled,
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
    const core = createCore([
      {
        id: 'gdrive',
        hostId: WIN_HOST,
        hostPrefix: 'G:\\My Drive',
        localPrefix: mappedDir
      }
    ])

    const revealed = await openRemoteMappedLocalPath(
      core,
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\project\\script.sh', mode: 'reveal' },
      {
        inspectFile: async () => 'open',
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
      core,
      { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\project\\script.sh', mode: 'open' },
      {
        inspectFile: async () => 'reveal',
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder
      }
    )
    expect(blockedLaunch).toEqual({ status: 'revealed', localPath: localFile })
    expect(showInFolder).toHaveBeenCalledTimes(1)
    expect(openInDefaultApp).not.toHaveBeenCalled()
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
      const core = createCore([
        {
          id: 'gdrive',
          hostId: WIN_HOST,
          hostPrefix: 'G:\\My Drive',
          localPrefix: mappedDir
        }
      ])
      const deps = {
        inspectFile: async () => 'open' as const,
        openInDefaultApp,
        openInCodeEditor: async () => false,
        showInFolder
      }

      await expect(
        openRemoteMappedLocalPath(
          core,
          { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\project\\escape.txt', mode: 'open' },
          deps
        )
      ).resolves.toEqual({ status: 'outside-mapping', localPath: escapeLink })

      await expect(
        openRemoteMappedLocalPath(
          core,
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
      const core = createCore([
        {
          id: 'gdrive',
          hostId: WIN_HOST,
          hostPrefix: 'G:\\My Drive',
          localPrefix: mappedDir
        }
      ])

      const result = await openRemoteMappedLocalPath(
        core,
        { hostId: WIN_HOST, remotePath: 'G:\\My Drive\\alias.txt', mode: 'open' },
        {
          inspectFile: async () => 'open',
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
