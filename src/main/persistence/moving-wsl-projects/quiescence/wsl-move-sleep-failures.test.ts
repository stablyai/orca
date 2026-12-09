import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSleepOutcome } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import { WORKSPACE_SELECTOR_NOT_FOUND } from '../../../runtime/workspaces/catalog/workspace-selector-candidates'
import { listWorktreeGraphSharedStrict } from '../../../git/worktrees/catalog/worktree-scan-cache'
import { wslMoveSleepFailures } from './wsl-move-sleep-failures'

vi.mock('../../../git/worktrees/catalog/worktree-scan-cache', () => ({
  listWorktreeGraphSharedStrict: vi.fn()
}))
const listing = vi.mocked(listWorktreeGraphSharedStrict)

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'wsl-move-sleep-failures-'))
  // A live worktree: Git writes a `.git` file into every linked checkout.
  mkdirSync(join(root, 'live'))
  writeFileSync(join(root, 'live', '.git'), 'gitdir: /repo/.git/worktrees/live\n')
  // A checkout Git's listing missed (a listing gap): it keeps its `.git`.
  mkdirSync(join(root, 'unlisted-git'))
  writeFileSync(join(root, 'unlisted-git', '.git'), 'gitdir: /repo/.git/worktrees/unlisted-git\n')
  // #61856: a removed worktree whose path came back as an empty folder.
  mkdirSync(join(root, 'empty'))
  // A leftover folder with files but no `.git`.
  mkdirSync(join(root, 'leftover'))
  writeFileSync(join(root, 'leftover', 'notes.txt'), 'x')
  listing.mockReset()
  listing.mockResolvedValue([listed('live')])
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const store = () => ({
  getRepos: () => [{ id: 'repo-1', path: root, displayName: 'repo', badgeColor: '', addedAt: 0 }]
})
const listed = (folder: string) => ({
  path: join(root, folder),
  head: '',
  branch: '',
  isBare: false,
  isMainWorktree: false
})
const id = (folder: string) => `repo-1::${join(root, folder)}`
const notFound = (folder: string): WorkspaceSleepOutcome => ({
  worktreeId: id(folder),
  failure: WORKSPACE_SELECTOR_NOT_FOUND,
  chatFailed: false,
  receipts: []
})
const failures = (folders: string[], hasLiveTerminal = () => false) =>
  wslMoveSleepFailures(folders.map(notFound), { store: store(), hasLiveTerminal })

describe('wslMoveSleepFailures', () => {
  it('counts a worktree Git does not list and whose folder is gone as paused', async () => {
    await expect(failures(['deleted-outside-orca'])).resolves.toEqual([])
    expect(listing).not.toHaveBeenCalled()
  })

  it('counts unlisted folders without `.git` as paused, with one Git listing per repo', async () => {
    await expect(failures(['empty', 'leftover'])).resolves.toEqual([])
    expect(listing).toHaveBeenCalledTimes(1)
  })

  it('keeps refusing a folder without `.git` that Git still lists', async () => {
    listing.mockResolvedValue([listed('empty')])
    await expect(failures(['empty'])).resolves.toEqual([id('empty')])
  })

  it('keeps refusing a folder without `.git` when Git cannot list the repo', async () => {
    listing.mockRejectedValue(new Error('git failed'))
    await expect(failures(['empty'])).resolves.toEqual([id('empty')])
  })

  it('keeps refusing a not-found worktree that still has `.git`, even when Git does not list it', async () => {
    await expect(failures(['unlisted-git', 'live'])).resolves.toEqual([
      id('unlisted-git'),
      id('live')
    ])
  })

  it('keeps refusing a removed worktree while a terminal of it runs', async () => {
    await expect(failures(['empty', 'deleted-outside-orca'], () => true)).resolves.toEqual([
      id('empty'),
      id('deleted-outside-orca')
    ])
  })
})
