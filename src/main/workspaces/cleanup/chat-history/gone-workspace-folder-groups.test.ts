import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, utimesSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { withCatalogReads } from '../../../runtime/construction/test-context/catalog-reads-fixture'
import * as folders from './deleted-workspace-folders'
import { sweepGoneWorkspaceFolderGroups } from './gone-workspace-folder-groups'

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fsPromises>()
  return { ...real, readdir: vi.fn(real.readdir) }
})
vi.mock('./deleted-workspace-folders', async (importOriginal) => {
  const real = await importOriginal<typeof folders>()
  return { ...real, listedCatalogFingerprint: vi.fn(real.listedCatalogFingerprint) }
})

// The one repo whose Orca workspace folder holds the gone worktree.
let repoPath = ''
let repoNestsWorkspaces: boolean | undefined
vi.mock('../workspace-cleanup-run-evidence', () => ({
  listWorkspaceCleanupOwnedRepos: () =>
    new Map([['repo', { id: 'repo', path: repoPath, nestWorkspaces: repoNestsWorkspaces }]])
}))

let root = ''
afterEach(() => {
  repoNestsWorkspaces = undefined
  rmSync(root, { recursive: true, force: true })
})

it('never sweeps a folder that only a project’s own "Folder per project" choice points at', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-gone-groups-'))
  repoPath = join(root, 'src', 'repo')
  // Not Orca's: on a flat host, any folder in the shared root can have the repo's name.
  mkdirSync(join(root, 'workspaces', 'repo'), { recursive: true })
  const scopePaths = async (nestWorkspaces: boolean) => {
    const raw = {
      getSettings: () => ({ workspaceDir: join(root, 'workspaces'), nestWorkspaces }),
      getRepos: () => [],
      getFolderWorkspaces: () => [],
      getAllWorktreeMeta: () => ({}),
      getAllWorktreeMetaForHost: () => ({})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test double with only the catalog reads the parent lookup uses.
    const store = raw as unknown as RuntimeStore
    const listed = await folders.readListedFolders(store)
    return (await folders.readWorkspaceParents(store, listed)).scopePaths
  }

  repoNestsWorkspaces = true
  expect(await scopePaths(false)).toEqual([])
  repoNestsWorkspaces = false
  expect(await scopePaths(true)).toContain(join(root, 'workspaces', 'repo'))
})

it('re-checks every deletion fresh, rebuilding only what changed', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-gone-groups-'))
  repoPath = join(root, 'src', 'repo')
  const parent = join(root, 'workspaces', 'repo')
  for (let index = 0; index < 50; index++) {
    mkdirSync(join(parent, `live-${index}`), { recursive: true })
  }
  // Settled long before the sweep, so its listing may be reused until the folder changes.
  const settledAt = new Date(2020, 0, 1)
  utimesSync(parent, settledAt, settledAt)
  const gone = join(parent, 'deleted-worktree')
  let written: (domains: readonly string[] | undefined) => void = () => {}
  const raw = {
    getSettings: () => ({ workspaceDir: join(root, 'workspaces'), nestWorkspaces: true }),
    getRepos: () => [],
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({}),
    getAllWorktreeMetaForHost: () => ({}),
    onStateWritten: (listener: typeof written) => {
      written = listener
      return () => {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test double with only the catalog reads and write subscription the sweep's checks use.
  const store = withCatalogReads(raw) as unknown as RuntimeStore
  const folder = await folders.goneFolderOf(gone)
  const scope = {
    store,
    isEnabled: () => true,
    listed: await folders.readListedFolders(store),
    parentIds: new Set([folder!.ancestorId])
  }
  const chats = Array.from({ length: 320 }, (_, index) => ({ path: gone, chat: index }))
  const fingerprints = vi.mocked(folders.listedCatalogFingerprint)
  const listings = vi.mocked(fsPromises.readdir)
  fingerprints.mockClear()
  listings.mockClear()
  const answers: boolean[] = []
  let settledListings = 0
  await sweepGoneWorkspaceFolderGroups(scope, chats, async (_key, group, check) => {
    for (const [index] of group.entries()) {
      if (index === 100) {
        written(['repos'])
      }
      if (index === 200) {
        settledListings = listings.mock.calls.length
        // Only a fresh listing finds this spelling (transcripts trim names): the next check refuses.
        mkdirSync(join(parent, 'deleted-worktree '))
      }
      if (index === 250) {
        rmSync(join(parent, 'deleted-worktree '), { recursive: true })
        utimesSync(parent, settledAt, settledAt)
        mkdirSync(gone)
      }
      answers.push((await check()) && (await check()))
    }
    return { deleted: 0, failed: 0, freedBytes: 0 }
  })
  expect(answers.slice(0, 200).every(Boolean)).toBe(true)
  expect(answers.slice(200).some(Boolean)).toBe(false)
  // One build, plus one after the catalog write; 641 checks would rebuild 641 times.
  expect(fingerprints.mock.calls.length).toBe(2)
  // While the folder stays settled its 400 checks list it once.
  expect(settledListings).toBe(1)
})

it('notices a symlinked folder above a listed path being retargeted', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-listed-links-'))
  for (const folder of ['a/child', 'b/child']) {
    mkdirSync(join(root, folder), { recursive: true })
  }
  const current = join(root, 'current')
  // Junctions need no privilege on Windows; elsewhere the type is ignored.
  symlinkSync(join(root, 'a'), current, 'junction')
  const raw = {
    getSettings: () => ({ workspaceDir: join(root, 'workspaces'), nestWorkspaces: true }),
    getRepos: () => [],
    getFolderWorkspaces: () => [{ folderPath: join(current, 'child') }],
    getAllWorktreeMeta: () => ({}),
    getAllWorktreeMetaForHost: () => ({})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test double with only the catalog reads the listed-folder proof uses.
  const listed = await folders.readListedFolders(withCatalogReads(raw) as unknown as RuntimeStore)
  expect(await folders.listedLinksUnchanged(listed)).toBe(true)
  unlinkSync(current)
  symlinkSync(join(root, 'b'), current, 'junction')
  expect(await folders.listedLinksUnchanged(listed)).toBe(false)
})
