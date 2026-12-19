import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { classifyFilesystemDirectoryEntries } from './filesystem-symlink-directory-entries'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined))
  )
})

describe('classifyFilesystemDirectoryEntries', () => {
  it('omits timestamps unless includeMetadata is enabled', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-dir-meta-'))
    tempDirs.push(dir)
    await writeFile(join(dir, 'notes.txt'), 'hello')
    await mkdir(join(dir, 'sub'))

    const dirents = await readdir(dir, { withFileTypes: true })
    const withoutMetadata = await classifyFilesystemDirectoryEntries(
      dir,
      dirents,
      false,
      async (path) => path,
      dir
    )
    expect(withoutMetadata.every((entry) => entry.mtimeMs === undefined)).toBe(true)
    expect(withoutMetadata.every((entry) => entry.birthtimeMs === undefined)).toBe(true)

    const withMetadata = await classifyFilesystemDirectoryEntries(
      dir,
      dirents,
      false,
      async (path) => path,
      dir,
      true
    )
    const notes = withMetadata.find((entry) => entry.name === 'notes.txt')
    const sub = withMetadata.find((entry) => entry.name === 'sub')
    expect(typeof notes?.mtimeMs).toBe('number')
    expect(typeof sub?.mtimeMs).toBe('number')
    expect(sub?.isDirectory).toBe(true)
  })
})
