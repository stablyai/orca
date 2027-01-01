import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ServerDirectoryBrowse } from '#shared/rpc-contract/filesystem/files-params'
import { RuntimeServerEnvironmentCommands } from './runtime-server-environment-commands'

/** Lists as the files.browseServerDir handler does, from params off the wire. */
async function browse(params: object) {
  const { path, ...options } = ServerDirectoryBrowse.parse(params)
  const { entries, ...listing } = await new RuntimeServerEnvironmentCommands().browseDirectory(
    path,
    options
  )
  return { ...listing, names: entries.map((entry) => entry.name) }
}

let root: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-browse-paging-')))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function seed(dir: string, names: string[]): Promise<void> {
  await mkdir(dir, { recursive: true })
  for (const name of names) {
    await writeFile(join(dir, name), '')
  }
}

it('answers a request without page fields with the whole folder, as phones and older clients expect', async () => {
  await seed(root, ['file10.txt', 'file2.txt', '.env'])
  await mkdir(join(root, 'src'))

  expect(await browse({ path: root })).toEqual({
    resolvedPath: root,
    pathFlavor: process.platform === 'win32' ? 'win32' : 'posix',
    names: ['src', '.env', 'file2.txt', 'file10.txt']
  })
})

it('continues after a cursor whose entry was deleted, without skipping or repeating one', async () => {
  await seed(root, ['file1.txt', 'file2.txt', 'file10.txt', 'file11.txt', '.env.txt', 'readme.md'])
  const page = { path: root, limit: 2, query: ' TXT ', hideDotfiles: true }
  expect(await browse(page)).toMatchObject({
    names: ['file1.txt', 'file2.txt'],
    total: 4,
    hasMore: true
  })

  await rm(join(root, 'file2.txt'))
  expect(await browse({ ...page, after: { name: 'file2.txt', isDirectory: false } })).toMatchObject(
    {
      names: ['file10.txt', 'file11.txt'],
      total: 3,
      hasMore: false
    }
  )
})

// Windows cannot hold a folder name that ends in a space.
it.skipIf(process.platform === 'win32')(
  'pages a folder whose name ends in a space, and never its trimmed sibling',
  async () => {
    await seed(join(root, 'foo'), ['sibling'])
    await seed(join(root, 'foo '), ['one', 'two'])
    const next = {
      path: join(root, 'foo ', '/'),
      limit: 1,
      after: { name: 'one', isDirectory: false }
    }
    expect(await browse(next)).toMatchObject({
      resolvedPath: join(root, 'foo '),
      names: ['two'],
      hasMore: false
    })

    await rm(join(root, 'foo '), { recursive: true })
    await expect(browse(next)).rejects.toThrow('ENOENT')
  }
)
