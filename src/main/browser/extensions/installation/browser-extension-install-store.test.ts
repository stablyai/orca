import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  BrowserWindow: { getAllWindows: () => [] },
  session: { fromPartition: vi.fn() }
}))

const { BrowserExtensionInstallStore } = await import('./browser-extension-install-store')
const { commitStagedWebStoreExtension } = await import('./browser-extension-webstore-install')

const ID_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const ID_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const ID_C = 'cccccccccccccccccccccccccccccccc'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

function record(id: string) {
  return {
    id,
    name: id.slice(0, 3),
    version: '1.0',
    path: `/ext/${id}`,
    source: 'unpacked' as const,
    iconPath: null,
    permissions: [],
    hostPermissions: [],
    optionsPage: null
  }
}

function isExtensionRecord(value: unknown): value is { id: string } {
  return (
    typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string'
  )
}

function savedExtensionIds(path: string): string[] {
  const saved: unknown = JSON.parse(readFileSync(path, 'utf8'))
  if (!Array.isArray(saved)) {
    throw new Error('installed.json is not a list')
  }
  return saved.filter(isExtensionRecord).map((entry) => entry.id)
}

describe('browser extension install store', () => {
  it.each([
    ['truncated JSON', '[{"id":"aaaa'],
    ['non-array JSON', '{"version":2,"extensions":[]}']
  ])(
    'refuses writes and preserves installed.json byte-for-byte on %s',
    async (_label, rawContents) => {
      const directory = makeTempDir('orca-extension-store-')
      const installedPath = join(directory, 'installed.json')
      writeFileSync(installedPath, rawContents)

      const store = new BrowserExtensionInstallStore(directory)
      expect(store.list()).toEqual([])
      expect(store.get(ID_A)).toBeNull()
      expect(store.listIfReadable()).toBeNull()
      expect(() => store.getForWrite(ID_A)).toThrow(/could not be read/)
      expect(() => store.save(record(ID_C))).toThrow(/could not be read/)
      await expect(store.remove(ID_A)).rejects.toThrow(/could not be read/)
      expect(readFileSync(installedPath, 'utf8')).toBe(rawContents)
    }
  )

  it('loads valid siblings of an unparseable newer-build row while writes and sweeps stay fail-closed', async () => {
    const directory = makeTempDir('orca-extension-store-')
    const installedPath = join(directory, 'installed.json')
    const rawContents = JSON.stringify([record(ID_A), { ...record(ID_B), source: 'enterprise' }])
    writeFileSync(installedPath, rawContents)

    const store = new BrowserExtensionInstallStore(directory)
    expect(store.list().map((entry) => entry.id)).toEqual([ID_A])
    expect(store.get(ID_A)?.id).toBe(ID_A)
    expect(store.get(ID_B)).toBeNull()
    // Sweep callers must still skip: the skipped row's id is installed, not stale.
    expect(store.listIfReadable()).toBeNull()
    expect(() => store.getForWrite(ID_A)).toThrow(/could not be read/)
    expect(() => store.save(record(ID_C))).toThrow(/could not be read/)
    await expect(store.remove(ID_A)).rejects.toThrow(/could not be read/)
    expect(readFileSync(installedPath, 'utf8')).toBe(rawContents)

    // A repaired file recovers without a restart.
    writeFileSync(installedPath, JSON.stringify([record(ID_A), record(ID_B)]))
    expect(store.listIfReadable()?.map((entry) => entry.id)).toEqual([ID_A, ID_B])
  })

  it('does not cache non-ENOENT read failures and preserves all entries once readable', () => {
    const directory = makeTempDir('orca-extension-store-')
    const installedPath = join(directory, 'installed.json')
    // A directory at installed.json triggers a real cross-platform non-ENOENT read error (EISDIR).
    mkdirSync(installedPath)

    const store = new BrowserExtensionInstallStore(directory)
    expect(store.list()).toEqual([])
    expect(store.listIfReadable()).toBeNull()
    expect(() => store.save(record(ID_C))).toThrow(/could not be read/)

    rmSync(installedPath, { recursive: true, force: true })
    writeFileSync(installedPath, JSON.stringify([record(ID_A), record(ID_B)]))

    expect(store.listIfReadable()?.map((entry) => entry.id)).toEqual([ID_A, ID_B])
    store.save(record(ID_C))
    expect(savedExtensionIds(installedPath)).toEqual([ID_A, ID_B, ID_C])
  })

  it('treats missing installed.json as empty and keeps cache unchanged when persist fails', () => {
    const directory = makeTempDir('orca-extension-store-')
    const store = new BrowserExtensionInstallStore(directory)
    expect(store.listIfReadable()).toEqual([])

    store.save(record(ID_A))
    expect(savedExtensionIds(join(directory, 'installed.json'))).toEqual([ID_A])

    // Block atomic temp write so persist() throws without touching installed.json.
    mkdirSync(join(directory, 'installed.json.tmp'))
    expect(() => store.save(record(ID_B))).toThrow()
    expect(store.list().map((entry) => entry.id)).toEqual([ID_A])
    expect(savedExtensionIds(join(directory, 'installed.json'))).toEqual([ID_A])
  })

  it('discards staged folder without touching existing version when installed.json is unreadable, and rolls back target when save fails after rename', async () => {
    mocks.userData = makeTempDir('orca-extension-webstore-commit-')
    const storeRoot = join(mocks.userData, 'browser-extensions')
    const installedPath = join(storeRoot, 'installed.json')
    const existingVersionDir = join(storeRoot, ID_A, '1.0')
    mkdirSync(existingVersionDir, { recursive: true })
    writeFileSync(join(existingVersionDir, 'marker.txt'), 'keep')
    writeFileSync(installedPath, '[{"id":"broken')

    const makeStaged = (version: string) => {
      const directory = join(storeRoot, ID_A, `.staging-${version}`)
      mkdirSync(directory, { recursive: true })
      writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ name: 'Ext', version }))
      return {
        extensionId: ID_A,
        version,
        directory,
        summary: {
          name: 'Ext',
          version,
          iconPath: null,
          permissions: [],
          hostPermissions: [],
          optionsPage: null
        },
        access: { permissions: [], hostPermissions: [] }
      }
    }

    const firstStaged = makeStaged('1.0')
    await expect(commitStagedWebStoreExtension(firstStaged, null)).rejects.toThrow(
      /could not be read/
    )
    expect(existsSync(firstStaged.directory)).toBe(false)
    expect(readFileSync(join(existingVersionDir, 'marker.txt'), 'utf8')).toBe('keep')

    // Now make installed.json readable, but block installed.json.tmp so store.save() fails after rename.
    rmSync(installedPath)
    mkdirSync(join(storeRoot, 'installed.json.tmp'))
    const secondStaged = makeStaged('2.0')
    await expect(commitStagedWebStoreExtension(secondStaged, null)).rejects.toThrow()
    expect(existsSync(secondStaged.directory)).toBe(false)
    expect(existsSync(join(storeRoot, ID_A, '2.0'))).toBe(false)
    expect(readFileSync(join(existingVersionDir, 'marker.txt'), 'utf8')).toBe('keep')
  })

  it('memoizes incomplete and corrupt installed.json by stat signature until the file changes', () => {
    const directory = makeTempDir('orca-extension-store-')
    const installedPath = join(directory, 'installed.json')
    writeFileSync(
      installedPath,
      JSON.stringify([record(ID_A), { ...record(ID_B), source: 'enterprise' }])
    )

    const parseSpy = vi.spyOn(JSON, 'parse')
    try {
      const store = new BrowserExtensionInstallStore(directory)
      expect(store.get(ID_A)?.id).toBe(ID_A)
      expect(store.get(ID_B)).toBeNull()
      expect(store.list().map((entry) => entry.id)).toEqual([ID_A])
      expect(store.listIfReadable()).toBeNull()
      expect(parseSpy).toHaveBeenCalledTimes(1)

      writeFileSync(installedPath, '[{"id":"broken')
      expect(store.list()).toEqual([])
      expect(store.get(ID_A)).toBeNull()
      expect(store.listIfReadable()).toBeNull()
      expect(parseSpy).toHaveBeenCalledTimes(2)

      writeFileSync(installedPath, JSON.stringify([record(ID_A), record(ID_B)]))
      expect(store.listIfReadable()?.map((entry) => entry.id)).toEqual([ID_A, ID_B])
      expect(parseSpy).toHaveBeenCalledTimes(3)
    } finally {
      parseSpy.mockRestore()
    }
  })

  it('backs off repeated failing legacy installTime migration writes during reads', () => {
    const directory = makeTempDir('orca-extension-store-')
    const installedPath = join(directory, 'installed.json')
    writeFileSync(installedPath, JSON.stringify([record(ID_A)]))
    mkdirSync(join(directory, 'installed.json.tmp'))

    const parseSpy = vi.spyOn(JSON, 'parse')
    try {
      const store = new BrowserExtensionInstallStore(directory)
      expect(store.get(ID_A)).toBeNull()
      expect(store.get(ID_A)).toBeNull()
      expect(store.list()).toEqual([])
      expect(store.listIfReadable()).toBeNull()
      expect(parseSpy).toHaveBeenCalledTimes(1)

      rmSync(join(directory, 'installed.json.tmp'), { recursive: true, force: true })
      // User-initiated writes bypass transient backoff and recover immediately.
      expect(store.getForWrite(ID_A)?.id).toBe(ID_A)
      expect(store.listIfReadable()?.map((entry) => entry.id)).toEqual([ID_A])
    } finally {
      parseSpy.mockRestore()
    }
  })
})
