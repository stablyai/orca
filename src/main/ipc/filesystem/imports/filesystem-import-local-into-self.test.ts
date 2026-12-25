import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { importOneSource } from './filesystem-import-local'

let root = ''
let project = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-import-nesting-'))
  project = join(root, 'project')
  await mkdir(join(project, 'sub'), { recursive: true })
  await writeFile(join(project, 'readme.md'), 'hello')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('importOneSource into the dropped folder', () => {
  it.each([
    ['its own subfolder', () => join(project, 'sub')],
    ['itself', () => project]
  ])('refuses a folder dropped onto %s', async (_label, destDir) => {
    const before = await readdir(destDir())

    const result = await importOneSource(project, destDir(), new Set())

    expect(result).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('subdirectory of self')
    })
    expect(await readdir(destDir())).toEqual(before)
  })

  it('refuses a destination reached through a link to the dropped folder', async () => {
    const link = join(root, 'link')
    await symlink(project, link, process.platform === 'win32' ? 'junction' : 'dir')

    const result = await importOneSource(project, join(link, 'sub'), new Set())

    expect(result).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('subdirectory of self')
    })
    expect(await readdir(join(project, 'sub'))).toEqual([])
  })

  it('still imports a folder dropped onto its parent as a renamed copy', async () => {
    const result = await importOneSource(project, root, new Set())

    expect(result).toMatchObject({
      status: 'imported',
      destPath: join(root, 'project copy'),
      renamed: true
    })
    expect((await readdir(join(root, 'project copy'))).sort()).toEqual(['readme.md', 'sub'])
  })

  it.each([
    ['release.v2', true, 'release.v2 copy'],
    ['notes.txt', false, 'notes copy.txt']
  ])('names the copy of %s next to its extension rule', async (name, isDirectory, expected) => {
    const source = join(root, 'src')
    const dest = join(root, 'dest')
    await mkdir(join(dest, ...(isDirectory ? [name] : [])), { recursive: true })
    await mkdir(source)
    if (isDirectory) {
      await mkdir(join(source, name))
    } else {
      await writeFile(join(source, name), 'a')
      await writeFile(join(dest, name), 'b')
    }

    const result = await importOneSource(join(source, name), dest, new Set())

    expect(result).toMatchObject({ status: 'imported', destPath: join(dest, expected) })
  })
})
