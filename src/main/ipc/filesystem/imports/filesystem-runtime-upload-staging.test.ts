import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { stageOneSourceForRuntimeUpload } from './filesystem-runtime-upload-staging'

const DIR_LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'

let root = ''
let outside = ''
let folder = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-upload-staging-'))
  outside = join(root, 'outside')
  folder = join(root, 'project')
  await mkdir(outside, { recursive: true })
  await writeFile(join(outside, 'secret.txt'), 'do-not-upload')
  await mkdir(join(folder, 'sub'), { recursive: true })
  await writeFile(join(folder, 'readme.md'), 'hello')
  await writeFile(join(folder, 'sub', 'app.txt'), 'world')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('stageOneSourceForRuntimeUpload symlink handling', () => {
  it('stages ordinary files while skipping nested directory, broken, cyclic, and file symlinks when skipNestedSymlinks is set', async () => {
    await symlink(outside, join(folder, 'linked-dir'), DIR_LINK_TYPE)
    await symlink(join(root, 'does-not-exist'), join(folder, 'sub', 'broken-link'), DIR_LINK_TYPE)
    await symlink(folder, join(folder, 'sub', 'loop'), DIR_LINK_TYPE)
    let expectedSkipped = 3
    if (process.platform !== 'win32') {
      await symlink(join(outside, 'secret.txt'), join(folder, 'linked-file.txt'))
      expectedSkipped += 1
    }

    const result = await stageOneSourceForRuntimeUpload(folder, 0, { skipNestedSymlinks: true })

    expect(result.status).toBe('staged')
    if (result.status !== 'staged') {
      return
    }
    expect(result.kind).toBe('directory')
    expect(result.name).toBe('project')
    expect(result.skippedSymlinkCount).toBe(expectedSkipped)
    const entryPaths = result.entries.map((entry) => `${entry.kind}:${entry.relativePath}`).sort()
    expect(entryPaths).toEqual([
      'directory:',
      'directory:sub',
      'file:readme.md',
      'file:sub/app.txt'
    ])
  })

  it('still rejects the whole folder on a nested symlink when skipNestedSymlinks is not set', async () => {
    await symlink(outside, join(folder, 'linked-dir'), DIR_LINK_TYPE)

    expect(await stageOneSourceForRuntimeUpload(folder, 0)).toEqual({
      sourcePath: folder,
      status: 'skipped',
      reason: 'symlink'
    })
  })

  it('skips a folder that contains only symlinks and no ordinary files as a skipped directory', async () => {
    const linksOnly = join(root, 'links-only')
    await mkdir(join(linksOnly, 'nested'), { recursive: true })
    await symlink(outside, join(linksOnly, 'a'), DIR_LINK_TYPE)
    await symlink(join(root, 'missing'), join(linksOnly, 'nested', 'b'), DIR_LINK_TYPE)

    const result = await stageOneSourceForRuntimeUpload(linksOnly, 0, { skipNestedSymlinks: true })

    expect(result).toEqual({
      sourcePath: linksOnly,
      status: 'skipped',
      reason: 'symlink',
      kind: 'directory'
    })
  })

  it('still refuses a top-level symlink even when skipNestedSymlinks is set', async () => {
    const dirLink = join(root, 'top-dir-link')
    await symlink(folder, dirLink, DIR_LINK_TYPE)

    expect(await stageOneSourceForRuntimeUpload(dirLink, 0, { skipNestedSymlinks: true })).toEqual({
      sourcePath: dirLink,
      status: 'skipped',
      reason: 'symlink'
    })

    if (process.platform !== 'win32') {
      const fileLink = join(root, 'top-file-link')
      await symlink(join(outside, 'secret.txt'), fileLink)
      expect(
        await stageOneSourceForRuntimeUpload(fileLink, 0, { skipNestedSymlinks: true })
      ).toEqual({
        sourcePath: fileLink,
        status: 'skipped',
        reason: 'symlink'
      })
    }
  })

  it('still stages a genuinely empty folder with no symlinks', async () => {
    const empty = join(root, 'empty')
    await mkdir(empty, { recursive: true })

    const result = await stageOneSourceForRuntimeUpload(empty, 0, { skipNestedSymlinks: true })

    expect(result).toEqual({
      sourcePath: empty,
      status: 'staged',
      name: 'empty',
      kind: 'directory',
      entries: [{ relativePath: '', kind: 'directory' }]
    })
  })
})
