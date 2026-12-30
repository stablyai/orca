import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodePath from 'node:path'
import type * as AsarTransparentFs from '../asar-transparent-fs'
import type { Store } from '../../persistence/loading-store/store'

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
  readlink: vi.fn(recordFsCall('readlink')),
  lstat: vi.fn(recordFsCall('lstat')),
  stat: vi.fn(recordFsCall('stat')),
  open: vi.fn(recordFsCall('open'))
}))
vi.mock('../asar-transparent-fs', async (importOriginal) => ({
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
vi.mock('../../workspaces/catalog/repo-worktrees', () => ({
  listRepoWorktreeGraph: vi.fn(async () => [])
}))
import {
  resolveLocalFileRequestPath,
  resolveLocalListRequestPath
} from './local-file-access-resolution'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import { approveUncHostForSession, clearApprovedUncHostsForTest } from './unc-host-approval'
import { parseUncHostNotAllowedError } from '#shared/file-access/local-file-access'
import { formatUncHostForDisplay, normalizeUncHostKey } from '#shared/file-access/unc-host'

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

// Background reads look at a path's links first; opening a share would sign in to its host.
describe('background reads naming a network share', () => {
  const platform = process.platform

  beforeEach(() => {
    fsCalls.length = 0
    clearApprovedUncHostsForTest()
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
  })

  const background = (target: string, access: unknown) =>
    guardWslUncPathAccess(target, () =>
      access === 'list'
        ? resolveLocalListRequestPath(target, { kind: 'project-folder-link' }, store)
        : resolveLocalFileRequestPath(target, access, store)
    )
  const kinds: [string, unknown][] = [
    ['chat-image', CHAT_IMAGE],
    ['document-resource', { kind: 'document-resource', documentPath: 'C:\\repo\\README.md' }],
    ['project-folder-link', 'list'],
    ['user-file', { kind: 'user-file' }]
  ]

  it.each(
    kinds.flatMap(([kind, access]) => networkTargets.map((target) => ({ kind, access, target })))
  )('refuses $target as $kind with no filesystem call', async ({ access, target }) => {
    await expect(background(target, access)).rejects.toThrow()
    expect(fsCalls).toEqual([])
  })

  it('looks for no links on a share, even one the user approved', async () => {
    approveUncHostForSession('attacker.example')
    const target = '\\\\attacker.example\\share\\x.png'
    await expect(background(target, { kind: 'user-file' })).resolves.toBe(target)
    expect(fsCalls).toEqual([])
  })
})
