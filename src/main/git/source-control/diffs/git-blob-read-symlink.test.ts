import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readWorkingTreeFile } from './git-blob-read'

const realPlatform = process.platform
let tempDir: string | null = null

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true })
    tempDir = null
  }
})

describe('readWorkingTreeFile symlink handling', () => {
  it('reads symlink target text instead of following into the target file body', async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'orca-symlink-diff-'))
    const targetPath = path.join(tempDir, 'prod.json')
    const linkPath = path.join(tempDir, 'current.json')
    await writeFile(targetPath, '{"env":"production","secret":"do-not-inline"}\n', 'utf8')
    await symlink('prod.json', linkPath)

    const blob = await readWorkingTreeFile(linkPath)

    expect(blob).toEqual({
      content: 'prod.json',
      isBinary: false,
      exists: true,
      isSymlink: true
    })
  })

  it('reads dangling symlink target text instead of reporting deletion', async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'orca-symlink-dangling-'))
    const linkPath = path.join(tempDir, 'broken-link')
    await symlink('missing-target.txt', linkPath)

    const blob = await readWorkingTreeFile(linkPath)

    expect(blob).toEqual({
      content: 'missing-target.txt',
      isBinary: false,
      exists: true,
      isSymlink: true
    })
  })

  it.each([
    { platform: 'win32', expected: 'dir/file' },
    { platform: 'linux', expected: 'dir\\file' }
  ])('reads a backslash target the way Git stores it on $platform', async (testCase) => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'orca-symlink-separator-'))
    const linkPath = path.join(tempDir, 'link')
    await symlink('dir\\file', linkPath)
    Object.defineProperty(process, 'platform', { value: testCase.platform })

    expect((await readWorkingTreeFile(linkPath)).content).toBe(testCase.expected)
  })
})
