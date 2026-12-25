import { afterEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../worktree-change-notifications', () => ({
  notifyWorktreeHeadIdentitiesChanged: vi.fn()
}))
vi.mock('electron', () => ({
  BrowserWindow: class {
    isDestroyed(): boolean {
      return false
    }
  }
}))

import { BrowserWindow } from 'electron'
import {
  git,
  initSeparatedDotGitRepo
} from '../../../git/worktrees/catalog/core-worktree-repo.test-fixture'
import { notifyWorktreeHeadIdentitiesChanged } from '../worktree-change-notifications'
import { resolveWorktreeCommonGitDirectory } from './worktree-common-git-directory'

import {
  createWorktreeHeadIdentityRefreshState,
  disposeWorktreeHeadIdentityRefreshState,
  refreshWorktreeHeadIdentities
} from './worktree-head-identity-refresh'
import {
  FULL_HEAD_IDENTITY_SCOPE,
  headIdentityEntryKey,
  PACKED_REFS_HEAD_IDENTITY_SCOPE,
  PRIMARY_HEAD_IDENTITY_SCOPE
} from './worktree-head-identity-scope'
import type { WorktreeHeadIdentity } from '../../../../shared/worktree/types'

const OID = 'a'.repeat(40)
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function addLinkedWorktree(commonDir: string, name: string, branch: string): Promise<void> {
  const entry = join(commonDir, 'worktrees', name)
  await mkdir(entry, { recursive: true })
  await writeFile(join(entry, 'HEAD'), `ref: ${branch}\n`)
  await writeFile(join(entry, 'gitdir'), `${join(commonDir, '..', '..', name, '.git')}\n`)
}

it('re-lists exactly once when a cached branch stops resolving, even if another pass evicted it first', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-head-refresh-'))
  tempDirs.push(root)
  const commonDir = join(root, 'repo', '.git')
  await mkdir(commonDir, { recursive: true })
  await writeFile(join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
  await addLinkedWorktree(commonDir, 'x', 'refs/heads/x')
  await addLinkedWorktree(commonDir, 'orphan', 'refs/heads/never-born')
  const packedRefs = join(commonDir, 'packed-refs')
  await writeFile(packedRefs, `${OID} refs/heads/main\n${OID} refs/heads/x\n`)

  const host = {
    path: commonDir,
    repos: new Map([['repo-1', {}]]),
    mainWindow: new BrowserWindow(),
    disposed: false
  }
  const state = createWorktreeHeadIdentityRefreshState()
  const relistsAfterPackedRefsPass = async (): Promise<number> => {
    let relists = 0
    await refreshWorktreeHeadIdentities(
      host,
      state,
      true,
      PACKED_REFS_HEAD_IDENTITY_SCOPE,
      () => {
        relists += 1
      },
      () => {}
    )
    return relists
  }

  try {
    await refreshWorktreeHeadIdentities(host, state, false, FULL_HEAD_IDENTITY_SCOPE)
    // The never-cached headless `orphan` entry alone owes no re-list.
    expect(await relistsAfterPackedRefsPass()).toBe(0)

    await writeFile(packedRefs, `${OID} refs/heads/main\n`)
    // A callback-less full pass (the rebaseline timer) evicts `x` before the packed-refs pass runs.
    await refreshWorktreeHeadIdentities(host, state, true, FULL_HEAD_IDENTITY_SCOPE)
    expect(await relistsAfterPackedRefsPass()).toBe(1)
    expect(await relistsAfterPackedRefsPass()).toBe(0)
  } finally {
    disposeWorktreeHeadIdentityRefreshState(state)
  }
})

it('hands a scoped pass a non-branch HEAD as detached', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-head-refresh-'))
  tempDirs.push(root)
  const commonDir = join(root, 'repo', '.git')
  await mkdir(commonDir, { recursive: true })
  await writeFile(join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
  await addLinkedWorktree(commonDir, 'x', 'refs/custom/head')
  await writeFile(
    join(commonDir, 'packed-refs'),
    `${OID} refs/heads/main\n${OID} refs/custom/head\n`
  )
  const host = {
    path: commonDir,
    repos: new Map([['repo-1', {}]]),
    mainWindow: new BrowserWindow(),
    disposed: false
  }
  const state = createWorktreeHeadIdentityRefreshState()
  let fresh: readonly WorktreeHeadIdentity[] = []

  try {
    await refreshWorktreeHeadIdentities(host, state, false, FULL_HEAD_IDENTITY_SCOPE)
    await refreshWorktreeHeadIdentities(
      host,
      state,
      true,
      {
        all: false,
        packedRefs: false,
        primary: false,
        listing: false,
        entryNames: new Set([headIdentityEntryKey('x')])
      },
      () => {},
      (_changed, verified) => {
        fresh = verified
      }
    )
    expect(fresh.map((identity) => identity.branch)).toEqual([null])
  } finally {
    disposeWorktreeHeadIdentityRefreshState(state)
  }
})

it('publishes a commit in a core.worktree checkout under that checkout, not the common dir parent (#30726)', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-head-core-worktree-')))
  tempDirs.push(root)
  const vault = initSeparatedDotGitRepo(root)

  const commonDir = await resolveWorktreeCommonGitDirectory({
    id: 'repo-1',
    path: vault,
    displayName: 'vault',
    badgeColor: '#000000',
    addedAt: 0
  })
  if (commonDir?.kind !== 'resolved') {
    throw new Error('expected a resolved common dir')
  }
  const mainWindow = new BrowserWindow()
  const host = {
    path: commonDir.path,
    repos: new Map([['repo-1', { primaryCheckoutPath: commonDir.primaryCheckoutPath }]]),
    mainWindow,
    disposed: false
  }
  const state = createWorktreeHeadIdentityRefreshState()
  try {
    await refreshWorktreeHeadIdentities(host, state, false, FULL_HEAD_IDENTITY_SCOPE)
    await writeFile(join(vault, 'note.md'), 'two\n')
    git(vault, ['commit', '-q', '-a', '-m', 'two'])
    vi.mocked(notifyWorktreeHeadIdentitiesChanged).mockClear()

    await refreshWorktreeHeadIdentities(host, state, true, PRIMARY_HEAD_IDENTITY_SCOPE)

    expect(notifyWorktreeHeadIdentitiesChanged).toHaveBeenCalledWith(mainWindow, 'repo-1', [
      {
        worktreePath: vault,
        head: git(vault, ['rev-parse', 'HEAD']),
        branch: git(vault, ['symbolic-ref', 'HEAD'])
      }
    ])
  } finally {
    disposeWorktreeHeadIdentityRefreshState(state)
  }
})
