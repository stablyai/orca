import { Readable, Writable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodePath from 'node:path'
import { importOneSource } from './filesystem-import-local'

// Windows path rules on every host; a fake volume so no real entry is ever created.
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof NodePath>('node:path')
  return { ...actual.win32, default: actual.win32 }
})

const { sourceTree, destEntries, createdPaths } = vi.hoisted(() => ({
  sourceTree: new Map<string, string[] | 'file'>(),
  destEntries: new Set<string>(),
  createdPaths: new Array<string>()
}))

function fakeStat(isDirectory: boolean) {
  return {
    isDirectory: () => isDirectory,
    isFile: () => !isDirectory,
    isSymbolicLink: () => false,
    size: 0,
    ino: 0,
    dev: 0
  }
}

function enoent(path: string): Error {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
}

// Windows answers EPERM to any fs call over UNC into a WSL drive mount.
function refuseUncDriveMount(path: string): void {
  if (/^\\\\wsl\.localhost\\[^\\]+\\mnt\\/i.test(path)) {
    throw Object.assign(new Error(`EPERM: ${path}`), { code: 'EPERM' })
  }
}

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mkdir: vi.fn(async (path: string) => {
    refuseUncDriveMount(path)
    createdPaths.push(path)
    destEntries.add(path)
  })
}))

vi.mock('../../../filesystem/asar-transparent-fs', () => ({
  lstat: vi.fn(async (path: string) => {
    refuseUncDriveMount(path)
    const source = sourceTree.get(path)
    if (source) {
      return fakeStat(source !== 'file')
    }
    if (destEntries.has(path)) {
      return fakeStat(true)
    }
    throw enoent(path)
  }),
  readdirWithFileTypes: vi.fn(async (path: string) => {
    refuseUncDriveMount(path)
    const children = sourceTree.get(path)
    if (!Array.isArray(children)) {
      throw enoent(path)
    }
    return children.map((name) => ({
      name,
      ...fakeStat(sourceTree.get(`${path}\\${name}`) !== 'file')
    }))
  }),
  open: vi.fn(async (path: string, flags: unknown) => {
    refuseUncDriveMount(path)
    if (flags === 'wx') {
      createdPaths.push(path)
      destEntries.add(path)
      return {
        createWriteStream: () => new Writable({ write: (_chunk, _encoding, done) => done() }),
        close: async () => {}
      }
    }
    return {
      stat: async () => fakeStat(false),
      createReadStream: () => Readable.from(['content']),
      close: async () => {}
    }
  }),
  lstatBigInt: vi.fn(async () => ({ ino: 0n, dev: 0n })),
  rm: vi.fn(async (path: string) => {
    for (const entry of destEntries) {
      if (entry === path || entry.startsWith(`${path}\\`)) {
        destEntries.delete(entry)
      }
    }
  }),
  unlink: vi.fn(async (path: string) => {
    destEntries.delete(path)
  })
}))

beforeEach(() => {
  sourceTree.clear()
  destEntries.clear()
  createdPaths.length = 0
  destEntries.add('C:\\repo')
})

function addSourceFolder(path: string, children: Record<string, 'file' | 'folder'>): void {
  sourceTree.set(path, Object.keys(children))
  for (const [name, kind] of Object.entries(children)) {
    sourceTree.set(`${path}\\${name}`, kind === 'file' ? 'file' : [])
  }
}

describe('importOneSource on Windows', () => {
  const unusableNestedEntries: [string, 'file' | 'folder'][] = [
    ['nul', 'folder'],
    ['bad.', 'folder'],
    ['con.txt', 'file'],
    ['notes.md:draft', 'file']
  ]

  it.each(unusableNestedEntries)(
    "refuses a nested '%s' %s and rolls back the dropped folder",
    async (name, kind) => {
      addSourceFolder('D:\\drop\\project', { 'readme.md': 'file', [name]: kind })

      const result = await importOneSource('D:\\drop\\project', 'C:\\repo', new Set())

      expect(result).toEqual({
        sourcePath: 'D:\\drop\\project',
        status: 'failed',
        reason: `'${name}' can't be used as a file or folder name on Windows`
      })
      expect(createdPaths).not.toContain(`C:\\repo\\project\\${name}`)
      expect([...destEntries]).toEqual(['C:\\repo'])
    }
  )

  it('refuses an unusable dropped folder or file name before creating it', async () => {
    addSourceFolder('D:\\drop\\aux', { 'readme.md': 'file' })
    sourceTree.set('D:\\drop\\notes.', 'file')

    const folderResult = await importOneSource('D:\\drop\\aux', 'C:\\repo', new Set())
    const fileResult = await importOneSource('D:\\drop\\notes.', 'C:\\repo', new Set())

    expect(folderResult).toMatchObject({
      status: 'failed',
      reason: "'aux' can't be used as a file or folder name on Windows"
    })
    expect(fileResult).toMatchObject({
      status: 'failed',
      reason: "'notes.' can't be used as a file or folder name on Windows"
    })
    expect(createdPaths).toEqual([])
  })

  it('still imports a folder whose names are usable on Windows', async () => {
    addSourceFolder('D:\\drop\\project', { 'readme.md': 'file', src: 'folder' })

    const result = await importOneSource('D:\\drop\\project', 'C:\\repo', new Set())

    expect(result).toMatchObject({ status: 'imported', destPath: 'C:\\repo\\project' })
    expect(createdPaths).toEqual([
      'C:\\repo\\project',
      'C:\\repo\\project\\readme.md',
      'C:\\repo\\project\\src'
    ])
  })
})

describe('importOneSource across a WSL drive mount opened by UNC path', () => {
  const realPlatform = process.platform
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    return () => Object.defineProperty(process, 'platform', { value: realPlatform })
  })

  it('copies into the drive path and reports the destination in UNC spelling', async () => {
    destEntries.add('C:\\work\\app')
    destEntries.add('C:\\work\\app\\notes.md')
    sourceTree.set('D:\\drop\\notes.md', 'file')

    const result = await importOneSource(
      'D:\\drop\\notes.md',
      '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\work\\app',
      new Set()
    )

    expect(result).toMatchObject({
      status: 'imported',
      destPath: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\work\\app\\notes copy.md',
      renamed: true
    })
    expect(createdPaths).toEqual(['C:\\work\\app\\notes copy.md'])
  })

  it('reads a source dragged from a drive-mount folder through its drive path', async () => {
    addSourceFolder('D:\\drop\\project', { 'readme.md': 'file' })

    const result = await importOneSource(
      '\\\\wsl.localhost\\Ubuntu\\mnt\\d\\drop\\project',
      'C:\\repo',
      new Set()
    )

    expect(result).toMatchObject({ status: 'imported', destPath: 'C:\\repo\\project' })
    expect(createdPaths).toEqual(['C:\\repo\\project', 'C:\\repo\\project\\readme.md'])
  })
})
