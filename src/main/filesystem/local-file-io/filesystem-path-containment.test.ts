import { rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ArchiveFsModule from '../asar-transparent-fs'
import type * as ContainmentModule from './filesystem-path-containment'
import {
  makeDistinctSiblings,
  makeOneDirectoryTwoSpellings,
  makeUnicodeScratchDir
} from './__fixtures__/unicode-path-fixtures'

const posixPath = path.posix
const win32Path = path.win32
const scratchDirs: string[] = []
const WSL_WT1 = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt-1'

type LiteralCase = readonly [target: string, roots: readonly string[], expected: boolean]

async function loadContainmentWith(
  pathImpl: typeof posixPath | typeof win32Path
): Promise<typeof ContainmentModule> {
  vi.resetModules()
  const mockPath = { ...pathImpl, posix: posixPath, win32: win32Path }
  vi.doMock('node:path', () => ({ ...mockPath, default: mockPath }))
  return import('./filesystem-path-containment')
}

async function verifyPlatformPathCases(
  pathImpl: typeof posixPath | typeof win32Path,
  literalCases: readonly LiteralCase[],
  extraRootGroups: readonly (readonly string[])[],
  extraTargets: readonly string[]
): Promise<void> {
  const { isDescendantOrEqualToAnyAsync } = await loadContainmentWith(pathImpl)
  for (const [target, roots, expected] of literalCases) {
    const label = `target=${JSON.stringify(target)} roots=${JSON.stringify(roots)}`
    expect(await isDescendantOrEqualToAnyAsync(target, roots), label).toBe(expected)
    expect(await isDescendantOrEqualToAnyAsync(target, new Set(roots)), label).toBe(expected)
  }
  const rootGroups = new Map(
    [...literalCases.map(([, r]) => r), ...extraRootGroups].map((r) => [JSON.stringify(r), r])
  ).values()
  const targets = [...new Set([...literalCases.map(([target]) => target), ...extraTargets])]
  for (const roots of rootGroups) {
    const rootSet = new Set(roots)
    for (const target of targets) {
      const expected = await isDescendantOrEqualToAnyAsync(target, roots)
      const actual = await isDescendantOrEqualToAnyAsync(target, rootSet)
      expect(actual, `target=${JSON.stringify(target)} roots=${JSON.stringify(roots)}`).toBe(
        expected
      )
    }
  }
}

afterEach(async () => {
  vi.doUnmock('node:path')
  vi.doUnmock('../asar-transparent-fs')
  vi.resetModules()
  await Promise.all(scratchDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const POSIX_CASES: readonly LiteralCase[] = [
  ['/work/file.ts', [], false],
  ['/work/file.ts', ['/'], true],
  ['/work/repo', ['/work/repo'], true],
  ['/work/repo/file.ts', ['/work/repo/'], true],
  ['/work/repo/..', ['/work/repo'], false],
  ['/work/repo/../outside', ['/work/repo'], false],
  ['/work/wt-10/file.ts', ['/work/wt-1'], false],
  ['/work/repo/file.ts', ['/Work/Repo'], false],
  ['../escape', ['.'], false],
  ['', ['.'], false]
]

const WINDOWS_CASES: readonly LiteralCase[] = [
  ['C:\\Work\\file.ts', [], false],
  ['C:\\Work\\file.ts', ['C:\\'], true],
  ['D:\\Work\\file.ts', ['C:\\'], false],
  ['C:\\Work\\Repo', ['C:\\Work\\Repo'], true],
  ['C:\\Work\\Repo\\file.ts', ['C:\\Work\\Repo\\'], true],
  ['c:\\work\\repo\\file.ts', ['C:\\Work\\Repo'], true],
  ['C:\\Work\\Repo\\..', ['C:\\Work\\Repo'], false],
  ['C:\\Work\\wt-10\\file.ts', ['C:\\Work\\wt-1'], false],
  ['\\\\server\\share\\team\\file.ts', ['\\\\server\\share\\team'], true],
  ['\\\\server\\share\\team-2\\file.ts', ['\\\\server\\share\\team'], false],
  [WSL_WT1, [WSL_WT1], true],
  [`${WSL_WT1}\\file.ts`, [WSL_WT1], true],
  [`${WSL_WT1}0\\file.ts`, [WSL_WT1], false],
  ['\\\\wsl.localhost\\Debian\\home\\dev\\wt-1\\file.ts', ['\\\\wsl.localhost\\Ubuntu\\'], false]
]

describe('isDescendantOrEqualToAnyAsync Set lookup equivalence', () => {
  it('matches POSIX and macOS rules across literal and generated path cases', async () => {
    const extraRoots = [['/work/wt-1', '/work/wt-10']]
    const extraTargets = ['/', '/work', '/work/repo/', '/work/repo/nested/file.ts', '.']
    await verifyPlatformPathCases(posixPath, POSIX_CASES, extraRoots, extraTargets)
  })

  it('matches Windows, drive root, UNC, and WSL rules across literal and generated path cases', async () => {
    const extraRoots = [
      ['C:\\Work\\wt-1', 'C:\\Work\\wt-10'],
      ['\\\\server\\share\\'],
      ['\\\\wsl$\\Ubuntu\\home\\dev\\wt-1']
    ]
    const extraTargets = [
      'C:\\',
      'c:\\',
      'C:\\Work\\Repo\\',
      '\\\\SERVER\\SHARE\\TEAM\\file.ts',
      '\\\\wsl$\\Ubuntu\\home\\dev\\wt-1\\file.ts'
    ]
    await verifyPlatformPathCases(win32Path, WINDOWS_CASES, extraRoots, extraTargets)
  })

  it('allows a Windows root in another letter case only when both spellings are one directory entry', async () => {
    const wslRecased = WSL_WT1.replace('wt-1', 'WT-1')
    type Entry = { dev: bigint; ino: bigint; link?: true; canonical?: string }
    const entries = new Map<string, Entry>([
      ['C:\\Work\\Repo', { dev: 7n, ino: 9007199254740992n }],
      ['c:\\work\\repo', { dev: 7n, ino: 9007199254740992n, canonical: 'C:\\Work\\Repo' }],
      // A sibling in a case-sensitive folder; as a plain number its id rounds to the root's.
      ['C:\\Work\\REPO', { dev: 7n, ino: 9007199254740993n }],
      ['D:\\Repo', { dev: 8n, ino: 0n }],
      ['d:\\repo', { dev: 8n, ino: 0n, canonical: 'D:\\Repo' }],
      // Node reads the invalid file id 0xffffffffffffffff as -1.
      ['E:\\Repo', { dev: 8n, ino: -1n }],
      ['e:\\repo', { dev: 8n, ino: -1n, canonical: 'E:\\Repo' }],
      ['F:\\Link', { dev: 8n, ino: 2n, link: true }],
      ['f:\\link', { dev: 8n, ino: 2n, link: true, canonical: 'F:\\Link' }],
      // Distinct siblings on a volume that repeats a file id.
      ['G:\\Repo', { dev: 8n, ino: 3n }],
      ['G:\\repo', { dev: 8n, ino: 3n }],
      [WSL_WT1, { dev: 9n, ino: 1n }],
      [wslRecased, { dev: 9n, ino: 1n, canonical: WSL_WT1 }]
    ])
    const readEntry = (target: string): Entry => {
      const entry = entries.get(target)
      if (!entry) {
        throw new Error('ENOENT')
      }
      return entry
    }
    vi.doMock('../asar-transparent-fs', async (importOriginal) => ({
      ...(await importOriginal<typeof ArchiveFsModule>()),
      lstatBigInt: async (target: string) => {
        const { dev, ino, link } = readEntry(target)
        return { dev, ino, isDirectory: () => !link }
      },
      realpath: async (target: string) => readEntry(target).canonical ?? target
    }))
    const { isDescendantOrEqualToAnyAsync } = await loadContainmentWith(win32Path)

    const cases: readonly LiteralCase[] = [
      ['c:\\work\\repo', ['C:\\Work\\Repo'], true],
      ['C:\\Work\\REPO', ['C:\\Work\\Repo'], false],
      ['C:\\WORK\\repo', ['C:\\Work\\Repo'], false],
      ['d:\\repo', ['D:\\Repo'], false],
      ['e:\\repo', ['E:\\Repo'], false],
      ['f:\\link', ['F:\\Link'], false],
      ['G:\\repo', ['G:\\Repo'], false],
      [wslRecased, [WSL_WT1], false]
    ]
    for (const [target, roots, expected] of cases) {
      expect(await isDescendantOrEqualToAnyAsync(target, roots), target).toBe(expected)
    }
  })

  it('preserves Unicode normalization rules and snapshots a live Set before awaiting', async () => {
    const { isDescendantOrEqualToAnyAsync } = await import('./filesystem-path-containment')
    const scratch = await makeUnicodeScratchDir('orca-containment-')
    scratchDirs.push(scratch)
    const { onDisk: nfdRoot, registered: nfcRoot } = await makeOneDirectoryTwoSpellings(scratch)
    const nfdFile = path.join(nfdRoot, 'test.txt')
    await writeFile(nfdFile, 'ok')

    expect(await isDescendantOrEqualToAnyAsync(nfdFile, new Set([nfcRoot]))).toBe(true)
    expect(await isDescendantOrEqualToAnyAsync(nfdFile, [nfcRoot])).toBe(true)
    expect(await isDescendantOrEqualToAnyAsync(nfdFile, new Set([nfdRoot]))).toBe(true)

    const shrinkingSet = new Set([nfcRoot])
    const pendingDelete = isDescendantOrEqualToAnyAsync(nfdFile, shrinkingSet)
    shrinkingSet.clear()
    expect(await pendingDelete).toBe(true)

    const missingNfcRoot = path.join(scratch, '미존재폴더'.normalize('NFC'))
    const missingNfdRoot = path.join(scratch, '미존재폴더'.normalize('NFD'))
    const growingSet = new Set([missingNfcRoot])
    const pendingAdd = isDescendantOrEqualToAnyAsync(
      path.join(missingNfdRoot, 'file.txt'),
      growingSet
    )
    growingSet.add(missingNfdRoot)
    expect(await pendingAdd).toBe(false)

    const distinct = await makeDistinctSiblings(scratch, '별개폴더')
    if (distinct) {
      const siblingFile = path.join(distinct.sibling, 'secret.txt')
      await writeFile(siblingFile, 'secret')
      expect(await isDescendantOrEqualToAnyAsync(siblingFile, new Set([distinct.registered]))).toBe(
        false
      )
      expect(await isDescendantOrEqualToAnyAsync(siblingFile, [distinct.registered])).toBe(false)
    }
  })
})
