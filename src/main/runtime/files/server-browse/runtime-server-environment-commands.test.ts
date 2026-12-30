import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeServerEnvironmentCommands } from './runtime-server-environment-commands'

const commands = new RuntimeServerEnvironmentCommands()
let root = ''
let parent = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-create-server-dir-'))
  parent = join(root, 'parent')
  await mkdir(parent)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

describe('RuntimeServerEnvironmentCommands.createDirectory', () => {
  it.skipIf(process.platform === 'win32')('creates one folder inside the parent', async () => {
    const name = `it's a "새 폴더"`
    await expect(commands.createDirectory(parent, name)).resolves.toEqual({
      createdPath: join(parent, name)
    })
    expect(await readdir(parent)).toEqual([name])
  })

  it.each(['', '  ', '.', '..', '../escape', 'a/b', 'a\\b', 'a\0b', 'a\nb'])(
    'refuses %j without touching the disk',
    async (name) => {
      await expect(commands.createDirectory(parent, name)).rejects.toThrow(/^Enter a folder name /)
      expect(await readdir(root)).toEqual(['parent'])
      expect(await readdir(parent)).toEqual([])
    }
  )

  it.skipIf(process.platform === 'win32')(
    'never creates in a sibling whose name lacks the trailing space',
    async () => {
      await mkdir(`${parent} `)
      await commands.createDirectory(`${parent} `, 'child')
      expect(await readdir(`${parent} `)).toEqual(['child'])
      expect(await readdir(parent)).toEqual([])
    }
  )

  it('never replaces an existing entry', async () => {
    await writeFile(join(parent, 'taken'), 'user content')
    await expect(commands.createDirectory(parent, 'taken')).rejects.toThrow(
      "A file or folder named 'taken' already exists in this location"
    )
    expect(await readFile(join(parent, 'taken'), 'utf8')).toBe('user content')
  })

  it('never creates a missing parent, nor inside a file', async () => {
    await expect(commands.createDirectory(join(root, 'missing'), 'child')).rejects.toThrow(
      /^Folder does not exist: /
    )
    await writeFile(join(root, 'file'), '')
    await expect(commands.createDirectory(join(root, 'file'), 'child')).rejects.toThrow(
      /^Path is not a folder: /
    )
    expect((await readdir(root)).sort()).toEqual(['file', 'parent'])
  })

  it("refuses Windows' drive list as a parent", async () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' })
    await expect(commands.createDirectory('/', 'child')).rejects.toThrow(
      'Open a drive before creating a folder'
    )
  })
})
