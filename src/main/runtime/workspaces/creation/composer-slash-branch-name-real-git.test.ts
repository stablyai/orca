import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { resolveComposerBranchNameOverrideForCreate } from '../../../../shared/new-workspace/composer-branch-selection'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { openWorktreeCreatePathClaim } from '../../../workspaces/creation/worktree-create-in-flight'
import { pendingWorktreeRemovals } from '../../../workspaces/removal/worktree-removal-table'
import { resolveRuntimeLocalWorktreeCreateCandidate } from './runtime-local-worktree-create-candidate'

const roots: string[] = []

beforeEach(() => {
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await removeTempDirs(roots.splice(0))
})

async function git(cwd: string, ...argv: string[]): Promise<string> {
  return (await gitExecFileAsync(argv, { cwd })).stdout.trim()
}

/** The branch Create resolves for a name typed in the composer's Branch mode with no branch picked. */
async function createdBranchFor(
  typed: string,
  prefix: { branchPrefix: string; branchPrefixCustom?: string } = { branchPrefix: 'none' },
  branchIntent?: 'create-exact',
  /** A workspace Orca is still deleting, which holds this branch until removal settles. */
  removingBranch?: string
): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-composer-slash-')))
  roots.push(root)
  await git(root, 'init', '--quiet', '-b', 'main', 'repo')
  const repoPath = join(root, 'repo')
  await git(repoPath, 'config', 'user.name', 'Composer Test')
  await git(repoPath, 'config', 'user.email', 'test@example.com')
  await git(repoPath, 'commit', '--quiet', '--allow-empty', '-m', 'base')
  const repo: Repo = { id: 'repo', path: repoPath, displayName: 'Repo', badgeColor: '', addedAt: 0 }
  const workspaceRoot = join(root, 'workspaces')
  const settings = { workspaceDir: workspaceRoot, nestWorkspaces: false, ...prefix }
  const branchNameOverride = resolveComposerBranchNameOverrideForCreate({
    branchNameOverride: undefined,
    branchAutoName: '',
    workspaceName: typed,
    preserveWorkspaceNameEdits: false,
    createBranchFromWorkspaceName: true
  })
  const removalId = `repo::${join(workspaceRoot, 'removing')}`
  if (removingBranch) {
    pendingWorktreeRemovals.set(removalId, {
      worktreeId: removalId,
      repoId: repo.id,
      repoPath,
      worktreePath: join(workspaceRoot, 'removing'),
      branch: removingBranch,
      head: await git(repoPath, 'rev-parse', 'HEAD'),
      deleteBranch: true,
      force: true,
      requestedAt: 0
    })
  }
  const pathClaim = openWorktreeCreatePathClaim()
  try {
    const candidate = await resolveRuntimeLocalWorktreeCreateCandidate({
      request: {
        repoSelector: repo.id,
        name: typed,
        baseBranch: 'main',
        branchNameOverride,
        // The composer sends no intent for a typed name until a branch is picked.
        ...(branchIntent ? { branchIntent } : {})
      },
      repo,
      settings,
      worktreePathSettings: settings,
      workspaceRoot,
      username: '',
      baseBranch: 'main',
      localWorktreeGitOptions: {},
      pathClaim
    })
    return candidate.branchName
  } finally {
    pathClaim.release()
    pendingWorktreeRemovals.delete(removalId)
  }
}

describe('a new branch typed in the composer Branch mode', () => {
  it.each([
    ['feature/Login page', 'feature/Login-page'],
    ['fix/login.', 'fix/login'],
    ['feat/ü:x', 'feat/ü-x']
  ])('cleans %s like an unslashed name instead of failing Create', async (typed, expected) => {
    await expect(createdBranchFor(typed)).resolves.toBe(expected)
  })

  it('adds no configured prefix to a cleaned slash name, as for a valid one', async () => {
    const prefix = { branchPrefix: 'custom', branchPrefixCustom: 'og' }
    await expect(createdBranchFor('feature/Login page', prefix)).resolves.toBe('feature/Login-page')
    await expect(createdBranchFor('feature/test', prefix)).resolves.toBe('feature/test')
  })

  it('keeps a slash name Git accepts exactly as typed', async () => {
    await expect(createdBranchFor('feature/test')).resolves.toBe('feature/test')
  })

  it("keeps Git's error for an exact-name create, which promises the name as given", async () => {
    await expect(
      createdBranchFor('feature/Login page', { branchPrefix: 'none' }, 'create-exact')
    ).rejects.toThrow('is not a valid branch name')
  })

  it('refuses a cleaned name whose branch a pending workspace removal still holds', async () => {
    await expect(
      createdBranchFor(
        'feature/Login page',
        { branchPrefix: 'none' },
        undefined,
        'feature/Login-page'
      )
    ).rejects.toThrow('still deleting')
  })

  it('still cleans a name without a slash', async () => {
    await expect(createdBranchFor('Login page')).resolves.toBe('Login-page')
  })
})
