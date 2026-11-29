import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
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
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000)
  utimesSync(parent, hourAgo, hourAgo)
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
        utimesSync(parent, hourAgo, hourAgo)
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
