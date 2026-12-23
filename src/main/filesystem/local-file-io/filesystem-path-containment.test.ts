import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ContainmentModule from './filesystem-path-containment'

const posixPath = path.posix
const win32Path = path.win32

const scratchDirs: string[] = []

async function makeScratchDir(): Promise<string> {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'orca-containment-'))
  scratchDirs.push(dir)
  return dir
}

function isEEXIST(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

async function loadContainmentWith(
  pathImpl: typeof posixPath | typeof win32Path
): Promise<typeof ContainmentModule> {
  vi.resetModules()
  const mockPath = {
    ...pathImpl,
    posix: posixPath,
    win32: win32Path
  }
  vi.doMock('node:path', () => ({ ...mockPath, default: mockPath }))
  return import('./filesystem-path-containment')
}

afterEach(async () => {
  vi.doUnmock('node:path')
  vi.resetModules()
  await Promise.all(scratchDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('isDescendantOrEqualToAnyAsync Set lookup equivalence', () => {
  it('matches the array scan across generated POSIX and macOS path cases', async () => {
    const { isDescendantOrEqualToAnyAsync } = await loadContainmentWith(posixPath)

    const rootGroups: readonly (readonly string[])[] = [
      [],
      ['/'],
      ['/work/repo'],
      ['/work/repo/'],
      ['/work/wt-1', '/work/wt-2', '/work/wt-10'],
      ['/Work/Repo'],
      ['.'],
      ['/work/repo', '/work/other']
    ]

    const targets: readonly string[] = [
      '/',
      '/work',
      '/work/repo',
      '/work/repo/',
      '/work/repo/file.ts',
      '/work/repo/nested/deep/file.ts',
      '/work/repo/..',
      '/work/repo/../outside',
      '/work/repo/a/b/../../../outside',
      '/work/repo/../repo/file.ts',
      '/work/repo-other/file.ts',
      '/work/wt-1/file.ts',
      '/work/wt-10/file.ts',
      '/work/wt-100/file.ts',
      '/work/Repo/file.ts',
      '/Work/Repo/file.ts',
      '/work/repo/sub/',
      '',
      '.',
      'sub/file.ts',
      '../escape'
    ]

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

    // Hardcoded security boundary checks on POSIX/macOS rules.
    expect(await isDescendantOrEqualToAnyAsync('/work/file.ts', new Set())).toBe(false)
    expect(await isDescendantOrEqualToAnyAsync('/work/file.ts', new Set(['/']))).toBe(true)
    expect(await isDescendantOrEqualToAnyAsync('/work/repo/..', new Set(['/work/repo']))).toBe(
      false
    )
    expect(
      await isDescendantOrEqualToAnyAsync('/work/repo/../outside', new Set(['/work/repo']))
    ).toBe(false)
    expect(
      await isDescendantOrEqualToAnyAsync('/work/wt-10/file.ts', new Set(['/work/wt-1']))
    ).toBe(false)
    expect(await isDescendantOrEqualToAnyAsync('/work/repo/file.ts', new Set(['/Work/Repo']))).toBe(
      false
    )
    expect(await isDescendantOrEqualToAnyAsync('../escape', new Set(['.']))).toBe(false)
    expect(await isDescendantOrEqualToAnyAsync('', new Set(['.']))).toBe(false)
  })

  it('matches the array scan across generated Windows, drive root, UNC, and WSL path cases', async () => {
    const { isDescendantOrEqualToAnyAsync } = await loadContainmentWith(win32Path)

    const rootGroups: readonly (readonly string[])[] = [
      [],
      ['C:\\'],
      ['D:\\'],
      ['C:\\Work\\Repo'],
      ['C:\\Work\\Repo\\'],
      ['C:\\Work\\wt-1', 'C:\\Work\\wt-10'],
      ['\\\\server\\share\\'],
      ['\\\\server\\share\\team'],
      ['\\\\wsl.localhost\\Ubuntu\\'],
      ['\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt-1'],
      ['\\\\wsl$\\Ubuntu\\home\\dev\\wt-1']
    ]

    const targets: readonly string[] = [
      'C:\\',
      'c:\\',
      'D:\\',
      'C:\\Work\\Repo',
      'C:\\Work\\Repo\\',
      'C:\\Work\\Repo\\file.ts',
      'c:\\work\\repo\\file.ts',
      'C:\\Work\\Repo\\..',
      'C:\\Work\\Repo\\..\\outside',
      'C:\\Work\\Repo\\a\\b\\..\\..\\..\\outside',
      'C:\\Work\\Repo-other\\file.ts',
      'C:\\Work\\wt-1\\file.ts',
      'C:\\Work\\wt-10\\file.ts',
      'C:\\Work\\wt-100\\file.ts',
      'D:\\Work\\Repo\\file.ts',
      '\\\\server\\share\\',
      '\\\\server\\share\\file.ts',
      '\\\\server\\share\\team\\file.ts',
      '\\\\server\\share\\team-2\\file.ts',
      '\\\\server\\share-other\\file.ts',
      '\\\\SERVER\\SHARE\\TEAM\\file.ts',
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt-1\\file.ts',
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt-10\\file.ts',
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt-1\\..\\outside',
      '\\\\wsl.localhost\\Debian\\home\\dev\\wt-1\\file.ts',
      '\\\\wsl$\\Ubuntu\\home\\dev\\wt-1\\file.ts',
      '\\\\wsl$\\Ubuntu\\home\\dev\\wt-10\\file.ts'
    ]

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

    // Hardcoded security boundary checks on Windows rules.
    expect(await isDescendantOrEqualToAnyAsync('C:\\Work\\file.ts', new Set())).toBe(false)
    expect(await isDescendantOrEqualToAnyAsync('C:\\Work\\file.ts', new Set(['C:\\']))).toBe(true)
    expect(await isDescendantOrEqualToAnyAsync('D:\\Work\\file.ts', new Set(['C:\\']))).toBe(false)
    expect(
      await isDescendantOrEqualToAnyAsync('c:\\work\\repo\\file.ts', new Set(['C:\\Work\\Repo']))
    ).toBe(true)
    expect(
      await isDescendantOrEqualToAnyAsync('C:\\Work\\Repo\\..', new Set(['C:\\Work\\Repo']))
    ).toBe(false)
    expect(
      await isDescendantOrEqualToAnyAsync('C:\\Work\\wt-10\\file.ts', new Set(['C:\\Work\\wt-1']))
    ).toBe(false)
    expect(
      await isDescendantOrEqualToAnyAsync(
        '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt-1\\file.ts',
        new Set(['\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt-1'])
      )
    ).toBe(true)
    expect(
      await isDescendantOrEqualToAnyAsync(
        '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt-10\\file.ts',
        new Set(['\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt-1'])
      )
    ).toBe(false)
    expect(
      await isDescendantOrEqualToAnyAsync(
        '\\\\wsl.localhost\\Debian\\home\\dev\\wt-1\\file.ts',
        new Set(['\\\\wsl.localhost\\Ubuntu\\'])
      )
    ).toBe(false)
  })

  it('preserves Unicode normalization rules and snapshots a live Set before awaiting', async () => {
    const { isDescendantOrEqualToAnyAsync } = await import('./filesystem-path-containment')
    const scratch = await makeScratchDir()
    const folder = '테스트프로젝트'
    const nfcRoot = path.join(scratch, folder.normalize('NFC'))
    const nfdRoot = path.join(scratch, folder.normalize('NFD'))
    await mkdir(nfdRoot)
    try {
      await symlink(nfdRoot, nfcRoot, 'junction')
    } catch (error) {
      if (!isEEXIST(error)) {
        throw error
      }
    }
    const nfdFile = path.join(nfdRoot, 'test.txt')
    await writeFile(nfdFile, 'ok')

    // NFC root with NFD target: same filesystem object passes for both Set and Array.
    expect(await isDescendantOrEqualToAnyAsync(nfdFile, new Set([nfcRoot]))).toBe(true)
    expect(await isDescendantOrEqualToAnyAsync(nfdFile, [nfcRoot])).toBe(true)
    expect(await isDescendantOrEqualToAnyAsync(nfdFile, new Set([nfdRoot]))).toBe(true)

    // Deleting from the Set after the async Unicode check starts must not lose the snapshot.
    const shrinkingSet = new Set([nfcRoot])
    const pendingDelete = isDescendantOrEqualToAnyAsync(nfdFile, shrinkingSet)
    shrinkingSet.clear()
    expect(await pendingDelete).toBe(true)

    // Adding to the Set after an async Unicode check starts must not retroactively allow it.
    const missingNfcRoot = path.join(scratch, '미존재폴더'.normalize('NFC'))
    const missingNfdRoot = path.join(scratch, '미존재폴더'.normalize('NFD'))
    const missingNfdFile = path.join(missingNfdRoot, 'file.txt')
    const growingSet = new Set([missingNfcRoot])
    const pendingAdd = isDescendantOrEqualToAnyAsync(missingNfdFile, growingSet)
    growingSet.add(missingNfdRoot)
    expect(await pendingAdd).toBe(false)

    // Distinct canonically equal siblings on byte-exact filesystems must still be denied.
    const distinctNfc = path.join(scratch, '별개폴더'.normalize('NFC'))
    const distinctNfd = path.join(scratch, '별개폴더'.normalize('NFD'))
    await mkdir(distinctNfc)
    let distinctCreated = true
    try {
      await mkdir(distinctNfd)
    } catch (error) {
      if (isEEXIST(error)) {
        distinctCreated = false
      } else {
        throw error
      }
    }
    if (distinctCreated) {
      const siblingFile = path.join(distinctNfd, 'secret.txt')
      await writeFile(siblingFile, 'secret')
      expect(await isDescendantOrEqualToAnyAsync(siblingFile, new Set([distinctNfc]))).toBe(false)
      expect(await isDescendantOrEqualToAnyAsync(siblingFile, [distinctNfc])).toBe(false)
    }
  })
})
