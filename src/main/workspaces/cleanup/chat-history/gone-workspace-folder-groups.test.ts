import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, utimesSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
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
vi.mock('../workspace-cleanup-run-evidence', () => ({
  listWorkspaceCleanupOwnedRepos: () => new Map([['repo', { id: 'repo', path: repoPath }]])
}))

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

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
  const store = raw as unknown as RuntimeStore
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

it('stops deleting under a host Workspace Directory cleared during the sweep', async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-gone-host-root-'))
  repoPath = join(root, 'src', 'repo')
  const hostRoot = join(root, 'host-workspaces')
  mkdirSync(join(hostRoot, 'repo'), { recursive: true })
  const gone = join(hostRoot, 'repo', 'deleted-worktree')
  let hostSettingOverrides: object = { local: { defaultWorktreeLocation: hostRoot } }
  const raw = {
    getSettings: () => ({
      workspaceDir: join(root, 'workspaces'),
      nestWorkspaces: true,
      hostSettingOverrides
    }),
    getRepos: () => [],
    getFolderWorkspaces: () => [],
    getAllWorktreeMeta: () => ({}),
    getAllWorktreeMetaForHost: () => ({})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test double with only the catalog reads the sweep's checks use.
  const store = raw as unknown as RuntimeStore
  const listed = await folders.readListedFolders(store)
  const { ids } = await folders.readWorkspaceParents(store, listed)
  const answers: boolean[] = []
  await sweepGoneWorkspaceFolderGroups(
    { store, isEnabled: () => true, listed, parentIds: ids },
    [{ path: gone, chat: 0 }],
    async (_key, _group, check) => {
      answers.push(await check())
      hostSettingOverrides = {}
      answers.push(await check())
      return { deleted: 0, failed: 0, freedBytes: 0 }
    }
  )
  expect(answers).toEqual([true, false])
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
  const listed = await folders.readListedFolders(raw as unknown as RuntimeStore)
  expect(await folders.listedLinksUnchanged(listed)).toBe(true)
  unlinkSync(current)
  symlinkSync(join(root, 'b'), current, 'junction')
  expect(await folders.listedLinksUnchanged(listed)).toBe(false)
})
