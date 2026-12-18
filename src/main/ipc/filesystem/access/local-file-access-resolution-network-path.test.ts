import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodePath from 'node:path'
import type * as AsarTransparentFs from '../../../filesystem/asar-transparent-fs'
import type { Store } from '../../../persistence/loading-store/store'

// Use Windows paths on every host to prove UNC credential-leak rejection happens before filesystem access.
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof NodePath>('node:path')
  return { ...actual.win32, default: actual.win32 }
})

const { fsCalls, recordFsCall } = vi.hoisted(() => {
  const calls: string[] = []
  const record = (name: string) => async (target: unknown) => {
    calls.push(`${name} ${String(target)}`)
    if (name !== 'realpath') {
      return { isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false }
    }
    // A local image resolving to a network share.
    if (String(target).endsWith('share-link.png')) {
      return '\\\\nas\\pics\\shot.png'
    }
    // A project-local name resolving to a device.
    return String(target).endsWith('dev-link.png') ? 'C:\\repo\\CON.png' : target
  }
  return { fsCalls: calls, recordFsCall: record }
})

vi.mock('node:fs/promises', () => ({
  stat: vi.fn(recordFsCall('stat')),
  open: vi.fn(recordFsCall('open'))
}))
vi.mock('../../../filesystem/asar-transparent-fs', async (importOriginal) => ({
  ...(await importOriginal<typeof AsarTransparentFs>()),
  realpathWithoutArchiveLock: vi.fn(recordFsCall('realpath')),
  lstatWithoutArchiveLock: vi.fn(recordFsCall('lstat')),
  openWithoutArchiveLock: vi.fn(recordFsCall('open'))
}))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    statSync: vi.fn((target: unknown) => {
      fsCalls.push(`statSync ${String(target)}`)
      throw new Error('statSync is not expected')
    })
  }
})
vi.mock('electron', () => ({ app: { getPath: () => 'C:\\Users\\me\\AppData\\Roaming\\Orca' } }))
vi.mock('../../../workspaces/catalog/repo-worktrees', () => ({
  listRepoWorktreeGraph: vi.fn(async () => [])
}))
import { resolveLocalFileRequestPath } from './local-file-access-resolution'
import { approveUncHostForSession, clearApprovedUncHostsForTest } from './unc-host-approval'
import { parseUncHostNotAllowedError } from '../../../../shared/file-access/local-file-access'
import {
  formatUncHostForDisplay,
  normalizeUncHostKey
} from '../../../../shared/file-access/unc-host'
import { parseFileUriPath } from '../../../daemon/emulation/osc7-file-uri'
import { localFileUriPath } from '../../shell/shell-owned-path-target'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization reads only these Store members.
const store = {
  getRepos: () => [
    { id: 'repo', path: 'C:\\repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 }
  ],
  getProjects: () => [],
  getProjectGroups: () => [],
  getFolderWorkspaces: () => [],
  getSettings: () => ({ nestWorkspaces: false, workspaceDir: '' })
} as unknown as Store

const networkTargets = [
  '\\\\attacker.example\\share\\x.png',
  '//attacker.example/share/x.png',
  '\\\\?\\UNC\\attacker.example\\share\\x.png'
]

describe('document images on a network share', () => {
  beforeEach(() => {
    fsCalls.length = 0
  })

  it.each(networkTargets)(
    'refuses %s from a project document without touching it',
    async (target) => {
      await expect(
        resolveLocalFileRequestPath(
          target,
          { kind: 'document-resource', documentPath: 'C:\\repo\\README.md' },
          store
        )
      ).rejects.toThrow('Access denied')
      expect(fsCalls.filter((call) => call.includes('attacker'))).toEqual([])
    }
  )
})

it('limits public artifact reads to the document folder even inside a registered repo', async () => {
  const access = {
    kind: 'document-resource',
    documentPath: 'C:\\repo\\report\\index.html',
    folderOnly: true
  }
  await expect(
    resolveLocalFileRequestPath('C:\\repo\\report\\banner.png', access, store)
  ).resolves.toBe('C:\\repo\\report\\banner.png')
  await expect(resolveLocalFileRequestPath('C:\\repo\\private.png', access, store)).rejects.toThrow(
    'Access denied'
  )
})

const CHAT_IMAGE = { kind: 'chat-image' } as const

describe('Windows reserved device names in automatic image loads', () => {
  beforeEach(() => {
    fsCalls.length = 0
  })

  const deviceTargets = [
    'C:\\Users\\me\\notes\\NUL.png',
    'C:\\Users\\me\\notes\\com1.jpg',
    'C:\\Users\\me\\notes\\Lpt9 .gif',
    'C:\\Users\\me\\notes\\aux..png',
    'C:\\Users\\me\\notes\\CON.tar.png',
    'C:\\Users\\me\\notes\\NUL:.png',
    'C:\\Users\\me\\notes\\COM1:.png',
    'C:\\Users\\me\\notes\\NUL:stream.png',
    'C:\\Users\\me\\notes\\CONIN$.png',
    'C:\\Users\\me\\notes\\CONOUT$',
    'C:\\Users\\me\\notes\\clock$.jpg',
    'C:\\Users\\me\\notes\\COM0.png',
    'C:\\Users\\me\\notes\\LPT0.png',
    'C:\\Users\\me\\notes\\com¹.png'
  ]

  it.each(deviceTargets)('refuses %s as a chat image without touching it', async (target) => {
    await expect(resolveLocalFileRequestPath(target, CHAT_IMAGE, store)).rejects.toThrow(
      'Access denied'
    )
    expect(fsCalls).toEqual([])
  })
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization reads only these Store members.
const shareProjectStore = {
  getRepos: () => [
    {
      id: 'repo',
      path: '\\\\server\\share\\repo',
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 0
    }
  ],
  getProjects: () => [],
  getProjectGroups: () => [],
  getFolderWorkspaces: () => [],
  getSettings: () => ({ nestWorkspaces: false, workspaceDir: '' })
} as unknown as Store

describe('automatic image loads and dot segments that resolve to a device name', () => {
  beforeEach(() => {
    fsCalls.length = 0
  })

  it('refuses a project image whose real target is a device name', async () => {
    await expect(
      resolveLocalFileRequestPath(
        'C:\\repo\\dev-link.png',
        { kind: 'document-resource', documentPath: 'C:\\repo\\README.md' },
        store
      )
    ).rejects.toThrow('Access denied')
  })
})

describe('automatic image loads on a network share', () => {
  beforeEach(() => {
    fsCalls.length = 0
  })

  // Unicode look-alike hosts must not bypass path-text rejection beside share documents.

  it.each(['\\\\bac\u212Aup\\notes\\x.png', '//bac\u212Aup/notes/x.png'])(
    'refuses the KELVIN SIGN host spelling %s beside a document on \\\\backup without touching it',
    async (target) => {
      await expect(
        resolveLocalFileRequestPath(
          target,
          { kind: 'document-resource', documentPath: '\\\\backup\\notes\\todo.md' },
          shareProjectStore
        )
      ).rejects.toThrow('Access denied')
      expect(fsCalls).toEqual([])
    }
  )
})

describe('user-named files on network shares vs WSL and registered shares', () => {
  beforeEach(() => {
    fsCalls.length = 0
    clearApprovedUncHostsForTest()
  })

  it.each([
    ['\\\\attacker.example\\share\\x.png', 'attacker.example'],
    ['//attacker.example/share/x.png', 'attacker.example'],
    ['\\\\attacker.example@SSL\\share\\x.png', 'attacker.example@SSL']
  ])(
    'refuses unapproved UNC path %s with a structured host error without touching fs',
    async (target, expectedHost) => {
      const error = await resolveLocalFileRequestPath(target, { kind: 'user-file' }, store).catch(
        (err: unknown) => err
      )
      expect(parseUncHostNotAllowedError(error)).toBe(expectedHost)
      expect(fsCalls.filter((call) => call.includes('attacker'))).toEqual([])
    }
  )

  it('always refuses device-namespace UNC paths even when the host is approved', async () => {
    approveUncHostForSession('attacker.example')
    await expect(
      resolveLocalFileRequestPath(
        '\\\\?\\UNC\\attacker.example\\share\\x.png',
        { kind: 'user-file' },
        store
      )
    ).rejects.toThrow('Access denied')
    expect(fsCalls).toEqual([])
  })

  it('permits an explicitly approved UNC host for the session or via persisted settings without approving sibling transports', async () => {
    approveUncHostForSession('ATTACKER.EXAMPLE')
    await expect(
      resolveLocalFileRequestPath(
        '\\\\attacker.example\\share\\x.png',
        { kind: 'user-file' },
        store
      )
    ).resolves.toBe('\\\\attacker.example\\share\\x.png')

    const webdavError = await resolveLocalFileRequestPath(
      '\\\\attacker.example@SSL\\share\\x.png',
      { kind: 'user-file' },
      store
    ).catch((err: unknown) => err)
    expect(parseUncHostNotAllowedError(webdavError)).toBe('attacker.example@SSL')

    clearApprovedUncHostsForTest()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: authorization reads only these Store members.
    const persistedStore = {
      ...store,
      getSettings: () => ({
        nestWorkspaces: false,
        workspaceDir: '',
        allowedUncHosts: ['fileserver.corp']
      })
    } as unknown as Store
    await expect(
      resolveLocalFileRequestPath(
        '\\\\FILESERVER.CORP\\team\\spec.md',
        { kind: 'user-file' },
        persistedStore
      )
    ).resolves.toBe('\\\\FILESERVER.CORP\\team\\spec.md')
  })

  it('still permits WSL UNC paths and files inside a registered SMB workspace without prompting', async () => {
    await expect(
      resolveLocalFileRequestPath(
        '\\\\wsl.localhost\\Ubuntu\\home\\dev\\file.ts',
        { kind: 'user-file' },
        store
      )
    ).resolves.toBe('\\\\wsl.localhost\\Ubuntu\\home\\dev\\file.ts')

    await expect(
      resolveLocalFileRequestPath(
        '\\\\server\\share\\repo\\src\\index.ts',
        { kind: 'user-file' },
        shareProjectStore
      )
    ).resolves.toBe('\\\\server\\share\\repo\\src\\index.ts')
  })

  it('rejects external UNC file URIs in daemon OSC 7 and localFileUriPath', () => {
    expect(
      parseFileUriPath('file://attacker.example/share/dir', { pathFlavor: 'win32' })
    ).toBeNull()
    expect(
      parseFileUriPath('file:////attacker.example/share/dir', { pathFlavor: 'win32' })
    ).toBeNull()
    for (const mixedUnc of [
      'file:///%5Cattacker.example%5Cshare',
      'file://localhost/%5Cattacker.example/share'
    ]) {
      expect(parseFileUriPath(mixedUnc, { pathFlavor: 'win32' })).toBeNull()
    }
    expect(
      parseFileUriPath('file://fileserver/share/dir', {
        pathFlavor: 'win32',
        uncHost: 'fileserver'
      })
    ).toBe('\\\\fileserver\\share\\dir')
    expect(parseFileUriPath('file://wsl.localhost/Ubuntu/home/dev', { pathFlavor: 'win32' })).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\dev'
    )
    expect(localFileUriPath('file:////attacker.example/share/file.txt')).toBeNull()
  })

  it('rejects URL-delimiter, percent-encoded, and invisible-char spoofing in UNC hosts and keeps display == key', () => {
    for (const spoofed of [
      'trusted.corp#.evil.com',
      'trusted.corp?.evil.com',
      'trusted%2ecorp',
      'file%73erver',
      'trusted\u00ad.corp',
      'trusted\u200b.corp',
      'trusted\u202e.corp',
      '@evil.com',
      'trusted.corp\nevil.com'
    ]) {
      expect(normalizeUncHostKey(spoofed)).toBe('')
      expect(formatUncHostForDisplay(spoofed)).toBe('')
    }
    for (const valid of ['trusted.corp:8080', 'bücher.example@SSL', 'FILESERVER.CORP']) {
      const displayed = formatUncHostForDisplay(valid)
      expect(displayed).not.toBe('')
      expect(normalizeUncHostKey(valid)).toBe(displayed.toLowerCase())
    }
    expect(formatUncHostForDisplay('bücher.example@SSL')).toBe('xn--bcher-kva.example@SSL')
  })
})
