import { beforeEach, expect, it, vi } from 'vitest'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodePath from 'node:path'
import type * as AsarTransparentFs from './asar-transparent-fs'
import { createLocalFile } from './local-file-io/filesystem-create-path'
import { renameLocalPathSerializedByDestination } from './destination-serialized-local-rename'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { createLocalFilesystemProvider } from '../providers/filesystem/local-provider'

// Windows path rules on every host; a fake volume so no real entry is ever created.
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof NodePath>('node:path')
  return { ...actual.win32, default: actual.win32 }
})

const { entries } = vi.hoisted(() => ({ entries: new Set<string>() }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  const enoent = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
  const eexist = (path: string) => Object.assign(new Error(`EEXIST: ${path}`), { code: 'EEXIST' })
  const existing = async (path: string) => {
    if (!entries.has(path)) {
      throw enoent(path)
    }
    return path
  }
  return {
    ...actual,
    lstat: vi.fn(async (path: string) => {
      await existing(path)
      return { isDirectory: () => true, isSymbolicLink: () => false, dev: 1, ino: path.length }
    }),
    realpath: vi.fn(existing),
    mkdir: vi.fn(async (path: string, options?: { recursive?: boolean }) => {
      if (!options?.recursive && entries.has(path)) {
        throw eexist(path)
      }
      entries.add(path)
    }),
    // Every create here uses 'wx'.
    writeFile: vi.fn(async (path: string) => {
      if (entries.has(path)) {
        throw eexist(path)
      }
      entries.add(path)
    }),
    rename: vi.fn(async (from: string, to: string) => {
      entries.delete(from)
      entries.add(to)
    })
  }
})

vi.mock('./asar-transparent-fs', async (importOriginal) => {
  const fakeVolume = await import('node:fs/promises')
  return {
    ...(await importOriginal<typeof AsarTransparentFs>()),
    lstat: fakeVolume.lstat,
    realpath: fakeVolume.realpath
  }
})

beforeEach(() => {
  entries.clear()
  entries.add('C:\\repo')
  entries.add('C:\\repo\\aux')
  entries.add('C:\\repo\\nul')
  entries.add('C:\\repo\\sub')
})

it('refuses names Windows tools cannot open, including a missing parent folder', async () => {
  for (const name of ['con.txt', 'notes.', 'README.md:draft', 'com1\\helpers.ts']) {
    const leaf = name.split('\\')[0]
    await expect(createLocalFile(`C:\\repo\\${name}`)).rejects.toThrow(
      `'${leaf}' can't be used as a file or folder name on Windows`
    )
  }
  await createLocalFile('C:\\repo\\new\\.env')
  // An existing folder keeps working, and WSL's Linux filesystem allows these names.
  await createLocalFile('C:\\repo\\aux\\helpers.ts')
  await createLocalFile('\\\\wsl.localhost\\Ubuntu\\home\\me\\con.txt')

  expect([...entries].sort()).toEqual([
    'C:\\repo',
    'C:\\repo\\aux',
    'C:\\repo\\aux\\helpers.ts',
    'C:\\repo\\new',
    'C:\\repo\\new\\.env',
    'C:\\repo\\nul',
    'C:\\repo\\sub',
    '\\\\wsl.localhost\\Ubuntu\\home\\me',
    '\\\\wsl.localhost\\Ubuntu\\home\\me\\con.txt'
  ])
})

it('refuses renaming to such a name but lets an entry that has one move or be renamed away', async () => {
  await expect(
    renameLocalPathSerializedByDestination('C:\\repo\\aux', 'C:\\repo\\com1.md')
  ).rejects.toThrow("'com1.md' can't be used as a file or folder name on Windows")
  await renameLocalPathSerializedByDestination('C:\\repo\\nul', 'C:\\repo\\sub\\nul')
  await renameLocalPathSerializedByDestination('C:\\repo\\sub\\nul', 'C:\\repo\\sub\\notes.md')

  expect([...entries].sort()).toEqual([
    'C:\\repo',
    'C:\\repo\\aux',
    'C:\\repo\\sub',
    'C:\\repo\\sub\\notes.md'
  ])
})

it('lets Undo restore a name that a rename moved an entry away from', async () => {
  entries.add('C:\\repo\\prn')
  await renameLocalPathSerializedByDestination('C:\\repo\\nul', 'C:\\repo\\a.md')
  await renameLocalPathSerializedByDestination('C:\\repo\\prn', 'C:\\repo\\b.md')
  await renameLocalPathSerializedByDestination('C:\\repo\\b.md', 'C:\\repo\\c.md')
  // Only the recorded entry may take its old name back, and never another reserved one.
  await expect(
    renameLocalPathSerializedByDestination('C:\\repo\\a.md', 'C:\\repo\\aux.md')
  ).rejects.toThrow("'aux.md' can't be used as a file or folder name on Windows")
  await expect(
    renameLocalPathSerializedByDestination('C:\\repo\\c.md', 'C:\\repo\\nul')
  ).rejects.toThrow("'nul' can't be used as a file or folder name on Windows")

  await renameLocalPathSerializedByDestination('C:\\repo\\a.md', 'C:\\repo\\nul')
  await renameLocalPathSerializedByDestination('C:\\repo\\c.md', 'C:\\repo\\b.md')
  await renameLocalPathSerializedByDestination('C:\\repo\\b.md', 'C:\\repo\\prn')

  expect([...entries].sort()).toEqual([
    'C:\\repo',
    'C:\\repo\\aux',
    'C:\\repo\\nul',
    'C:\\repo\\prn',
    'C:\\repo\\sub'
  ])
})

it('allows a case-only rename or move of an existing reserved name', async () => {
  entries.add('C:\\repo\\Con.txt')
  await renameLocalPathSerializedByDestination('C:\\repo\\Con.txt', 'C:\\repo\\con.txt')
  await renameLocalPathSerializedByDestination('C:\\repo\\aux', 'C:\\repo\\sub\\AUX')

  expect([...entries].sort()).toEqual([
    'C:\\repo',
    'C:\\repo\\con.txt',
    'C:\\repo\\nul',
    'C:\\repo\\sub',
    'C:\\repo\\sub\\AUX'
  ])
})

it('reports an existing entry with such a name as existing so it can be opened', async () => {
  await expect(createLocalFile('C:\\repo\\nul')).rejects.toThrow(
    "A file or folder named 'nul' already exists in this location"
  )
})

it('reports an existing folder as existing so nested creates can go through it', async () => {
  const provider = createWindowsProvider()

  await expect(provider.createDir('C:\\repo\\aux')).rejects.toThrow(
    "A file or folder named 'aux' already exists in this location"
  )
  await expect(provider.createDir('C:\\repo\\com1')).rejects.toThrow(
    "'com1' can't be used as a file or folder name on Windows"
  )
  expect(entries.has('C:\\repo\\com1')).toBe(false)
})

it('refuses an unusable name when creating a folder without clobbering', async () => {
  const provider = createWindowsProvider()

  await expect(provider.createDirNoClobber('C:\\repo\\bad.')).rejects.toThrow(
    "'bad.' can't be used as a file or folder name on Windows"
  )
  await expect(provider.createDirNoClobber('C:\\repo\\con.txt')).rejects.toThrow(
    "'con.txt' can't be used as a file or folder name on Windows"
  )
  await provider.createDirNoClobber('C:\\repo\\new-folder')

  expect(entries.has('C:\\repo\\bad.')).toBe(false)
  expect(entries.has('C:\\repo\\con.txt')).toBe(false)
  expect(entries.has('C:\\repo\\new-folder')).toBe(true)
})

function createWindowsProvider(): ReturnType<typeof createLocalFilesystemProvider> {
  return createLocalFilesystemProvider({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub authorizer ignores the store.
    requireStore: () => ({}) as RuntimeStore,
    resolveAuthorizedPath: async (path) => path
  })
}
