import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, utimesSync } from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { createAgentHookConsentService } from '../../../agent-hooks/installation/agent-hook-consent-service'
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
  let settings: Partial<GlobalSettings> = {
    workspaceDir: join(root, 'workspaces'),
    nestWorkspaces: true
  }
  const raw = {
    getSettings: () => settings,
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
  const consent = createAgentHookConsentService(
    {
      getSettings: raw.getSettings,
      updateSettings: (updates) => {
        settings = { ...settings, ...updates }
        written(['settings'])
      }
    },
    { shouldHydrateShellPath: false }
  )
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
      if (index === 90) {
        consent.dismiss('claude')
      }
      if (index === 100) {
        expect(fingerprints).toHaveBeenCalledTimes(1)
        written(['repos'])
      }
      if (index === 198) {
        settings = { ...settings, nestWorkspaces: false }
        written(['settings'])
      }
      if (index === 199) {
        // A rolled-back write restores the live layout without a second write notification.
        settings = { ...settings, nestWorkspaces: true }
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
  expect(answers.slice(0, 198).every(Boolean)).toBe(true)
  expect(answers.slice(198, 200)).toEqual([false, true])
  expect(answers.slice(200).some(Boolean)).toBe(false)
  // One initial build, one after the catalog write, and two layout changes. Dismissal adds none.
  expect(fingerprints.mock.calls.length).toBe(4)
  // While the folder stays settled the repeated checks list it once.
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
  const listed = await folders.readListedFolders(raw as unknown as RuntimeStore)
  expect(await folders.listedLinksUnchanged(listed)).toBe(true)
  unlinkSync(current)
  symlinkSync(join(root, 'b'), current, 'junction')
  expect(await folders.listedLinksUnchanged(listed)).toBe(false)
})
