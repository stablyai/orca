import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { interruptedRemovalStoppedDistro } from './interrupted-removal-stopped-distro'
import type { Repo } from '#shared/repository/repo-types'
import { composeWorktreeId } from '#shared/worktree/id'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type * as WorktreeRecords from '../../../git/worktrees/catalog/worktree-list-from-records'
import { isCheckoutEntryGone, readCheckoutEntry } from '../../../git/worktrees/checkout-entry'
import { isLocalWorktreeProvenRemoved } from './removed-local-worktree-proof'

const other = vi.hoisted((): { stoppedIn: string | null } => ({ stoppedIn: null }))
vi.mock('../../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  mayWorktreeWorkStartDistro: async () => other.stoppedIn !== null,
  distroWorktreeWorkMayStart: async () => other.stoppedIn
}))

let root: string
let repo: Repo
let worktreePath: string
let worktreeId: string
let repos: Repo[]
let meta: Record<string, Pick<WorktreeMeta, 'priorWorktreeIds'>>

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo.path, stdio: 'pipe' })
const isRemoved = (id = worktreeId) =>
  isLocalWorktreeProvenRemoved(
    {
      getRepos: () => repos,
      getRepo: (id) => repos.find((candidate) => candidate.id === id),
      getAllWorktreeMeta: () => meta
    },
    id
  )

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-removed-worktree-')))
  repo = { id: 'repo-1', path: join(root, 'repo'), displayName: 'repo', badgeColor: '', addedAt: 0 }
  repos = [repo]
  meta = {}
  other.stoppedIn = null
  worktreePath = join(root, 'worktrees', 'feature')
  worktreeId = composeWorktreeId(repo.id, worktreePath)
  mkdirSync(repo.path)
  git('init', '-q')
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  git('worktree', 'add', '-q', '-b', 'feature', worktreePath)
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('isLocalWorktreeProvenRemoved', () => {
  it('proves a worktree removed from disk, Git and Orca', async () => {
    git('worktree', 'remove', worktreePath)
    await expect(isRemoved()).resolves.toBe(true)
  })

  it.each<[string, () => void]>([
    ['is on disk but has no Orca row', () => {}],
    [
      'is on disk though its repo no longer registers it',
      () => rmSync(join(repo.path, '.git', 'worktrees', 'feature'), { recursive: true })
    ],
    ['is on an unmounted drive', () => renameSync(join(root, 'worktrees'), join(root, 'ejected'))],
    [
      'was renamed in Orca',
      () => {
        const moved = join(root, 'worktrees', 'renamed')
        git('worktree', 'move', worktreePath, moved)
        meta[composeWorktreeId(repo.id, moved)] = { priorWorktreeIds: [worktreeId] }
      }
    ],
    [
      'was moved outside Orca',
      () => {
        git('worktree', 'move', worktreePath, join(root, 'worktrees', 'moved'))
        meta[worktreeId] = {}
      }
    ],
    [
      'belongs to a project removed from Orca',
      () => {
        git('worktree', 'remove', worktreePath)
        repos = []
      }
    ],
    [
      'belongs to an SSH host',
      () => {
        git('worktree', 'remove', worktreePath)
        repos = [{ ...repo, connectionId: 'host-1' }]
      }
    ],
    [
      'has a repo that cannot be read',
      () => {
        git('worktree', 'remove', worktreePath)
        rmSync(repo.path, { recursive: true })
      }
    ],
    [
      'shares its project with one in a stopped distro',
      () => {
        git('worktree', 'remove', worktreePath)
        other.stoppedIn = 'Ubuntu'
      }
    ]
  ])('proves nothing when the worktree %s', async (_case, arrange) => {
    arrange()
    await expect(isRemoved()).resolves.toBe(false)
  })

  it('tells a moved checkout from a removed one by the entry Git keeps for it', async () => {
    const entry = await readCheckoutEntry(worktreePath)
    const [moved, again] = ['moved', 'again'].map((name) => join(root, 'worktrees', name))
    git('worktree', 'move', worktreePath, moved)
    renameSync(moved, again)
    git('worktree', 'repair', again)
    await expect(isCheckoutEntryGone(entry!)).resolves.toBe(false)
    git('worktree', 'remove', again)
    await expect(isCheckoutEntryGone(entry!)).resolves.toBe(true)
    await expect(isCheckoutEntryGone({ ...entry!, repository: 'other' })).resolves.toBe(false)
  })

  it('names the distro that finishing an interrupted removal in its project would start', async () => {
    other.stoppedIn = 'Ubuntu'
    const record = {
      worktreeId,
      repoId: repo.id,
      repoPath: repo.path,
      worktreePath,
      branch: 'feature',
      head: '',
      deleteBranch: false,
      force: true,
      requestedAt: 0
    }
    const store = partialRuntimeStore({
      getProjects: () => [],
      getRepos: () => [repo],
      getRepo: () => repo,
      getSettings: () => ({})
    })
    await expect(interruptedRemovalStoppedDistro(store, record)).resolves.toBe('Ubuntu')
  })

  it('proves nothing for a folder workspace', async () => {
    const instance = '::workspace:11111111-1111-4111-8111-111111111111'
    repos = [{ ...repo, kind: 'folder' }]
    await expect(isRemoved('folder:11111111-1111-4111-8111-111111111111')).resolves.toBe(false)
    await expect(isRemoved(`${worktreeId}-gone${instance}`)).resolves.toBe(false)
  })
})
