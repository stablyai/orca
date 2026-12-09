import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { FILE_METHODS } from '../../rpc/methods/files/files'
import { RuntimeServerEnvironmentCommands } from './runtime-server-environment-commands'

const server = new RuntimeServerEnvironmentCommands()
const runtime = {
  getRuntimeId: () => 'runtime-test',
  browseServerDir: server.browseDirectory.bind(server)
}
const dispatcher = new RpcDispatcher({
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatching files.browseServerDir reads only these two members.
  runtime: runtime as unknown as OrcaRuntimeService,
  methods: FILE_METHODS
})

async function browse(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await dispatcher.dispatch({
    id: 'browse',
    authToken: 'test',
    method: 'files.browseServerDir',
    params
  })
  if (!response.ok) {
    throw new Error(JSON.stringify(response))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a successful browse replies with a listing object.
  return response.result as Record<string, unknown>
}

function names(listing: Record<string, unknown>): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listings carry name entries.
  return (listing.entries as { name: string }[]).map((entry) => entry.name)
}

describe('files.browseServerDir paging', () => {
  let root: string

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-browse-paging-')))
    await mkdir(join(root, 'src'))
    await mkdir(join(root, '.git'))
    for (const name of ['file10.txt', 'file2.txt', '.env', 'Notes.TXT', 'readme.md']) {
      await writeFile(join(root, name), '')
    }
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('answers a request without page fields exactly as before paging', async () => {
    const listing = await browse({ path: root, markGitRepos: false })

    expect(Object.keys(listing).sort()).toEqual(['entries', 'pathFlavor', 'resolvedPath'])
    expect(names(listing)).toEqual([
      '.git',
      'src',
      '.env',
      'file2.txt',
      'file10.txt',
      'Notes.TXT',
      'readme.md'
    ])
  })

  it('pages the filtered listing after a cursor, even once the cursor entry is gone', async () => {
    const first = await browse({ path: root, limit: 3, hideDotfiles: true })
    expect(names(first)).toEqual(['src', 'file2.txt', 'file10.txt'])
    expect(first).toMatchObject({ total: 5, hasMore: true })

    await rm(join(root, 'file10.txt'))
    const rest = await browse({
      path: root,
      limit: 3,
      hideDotfiles: true,
      after: { name: 'file10.txt', isDirectory: false }
    })
    expect(names(rest)).toEqual(['Notes.TXT', 'readme.md'])
    expect(rest).toMatchObject({ total: 4, hasMore: false })

    const matching = await browse({ path: root, limit: 1, query: ' txt ' })
    expect(names(matching)).toEqual(['file2.txt'])
    expect(matching).toMatchObject({ total: 2, hasMore: true })
  })

  it('pages a folder whose name ends in whitespace, not its trimmed sibling', async () => {
    await mkdir(join(root, 'src '))
    for (const name of ['one', 'two']) {
      await writeFile(join(root, 'src ', name), '')
    }

    const first = await browse({ path: join(root, 'src '), limit: 1 })
    const rest = await browse({
      path: join(root, 'src '),
      limit: 1,
      after: { name: 'one', isDirectory: false }
    })

    expect([...names(first), ...names(rest)]).toEqual(['one', 'two'])
    expect(rest).toMatchObject({ resolvedPath: join(root, 'src '), total: 2, hasMore: false })
  })
})
