import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { useMacGitNames } from '../../git/mac-git-names.test-fixture'
import { gitPush } from '../../git/remotes/remote'
import { resolveUniqueBranchName } from '../../git/worktrees/checkout/branch-rename'
import {
  maybeAutoRenameBranchOnFirstWork,
  resetFirstWorkBranchRenameState,
  type FirstWorkBranchRenameDeps
} from './first-work-branch-rename'
import { clearFirstWorkAutomaticPause } from './first-work-generation-backoff'
import { firstWorkRenameDeps } from './first-work-rename-runtime'

const duringGeneration = vi.hoisted(() => vi.fn<() => void>())
vi.mock('../../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'claude' } }),
  generateBranchNameFromContext: async () => {
    duringGeneration()
    return { success: true, rawOutput: 'fix login redirect', slug: 'fix-login-redirect' }
  }
}))
vi.mock('./first-work-generation-target', () => ({
  stoppedGenerationDistro: async () => null,
  prepareGenerationTarget: async () => ({ kind: 'ready', target: {} })
}))

const tempDirs: string[] = []

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
}

async function clone(root: string, name: string): Promise<string> {
  git(root, 'clone', '-q', path.join(root, 'origin.git'), name)
  const dir = path.join(root, name)
  git(dir, 'config', 'user.email', `${name}@orca.local`)
  git(dir, 'config', 'user.name', name)
  return dir
}

async function setUp(
  settings: ReturnType<FirstWorkBranchRenameDeps['getSettings']> = { branchPrefix: 'none' }
) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-remote-collide-')))
  tempDirs.push(root)
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  const seed = await clone(root, 'seed')
  git(seed, 'commit', '-q', '--allow-empty', '-m', 'init')
  git(seed, 'push', '-q', 'origin', 'main')
  const user = await clone(root, 'user')
  git(user, 'checkout', '-q', '--no-track', '-b', 'nautilus', 'origin/main')
  git(user, 'commit', '-q', '--allow-empty', '-m', 'my work')
  const saved: Partial<WorktreeMeta> = {
    displayName: 'nautilus',
    pendingFirstAgentMessageRename: true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reading and writing the label uses only these store members.
  const store = {
    getRepos: () => [{ id: 'repo', path: user }],
    getWorktreeMeta: () => saved,
    setWorktreeMeta: (_target: unknown, updates: object) => Object.assign(saved, updates)
  } as unknown as Parameters<typeof firstWorkRenameDeps>[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a Git workspace's label never reaches the runtime.
  const label = firstWorkRenameDeps(store, {} as Parameters<typeof firstWorkRenameDeps>[1])
  const deps: FirstWorkBranchRenameDeps = {
    readIncarnation: () => 'incarnation-1',
    getSettings: () => ({ autoRenameBranchFromWork: true, ...settings }),
    getRepo: () => ({
      id: 'repo',
      path: user,
      displayName: 'repo',
      badgeColor: '#000000',
      addedAt: 0
    }),
    getAgentEnvResolvers: () => undefined,
    getGenerationRuntime: () => ({ kind: 'host' }),
    getCurrentDisplayName: label.getCurrentDisplayName,
    canRenameOrcaCreatedBranch: () => true,
    setDisplayName: label.setDisplayName,
    setRenameError: () => {},
    resolveWorktreeIdForTab: () => undefined,
    onRenamed: () => {},
    getTaskFolder: () => undefined,
    setTaskFolderMembers: () => {},
    moveReviewLinkBranch: label.moveReviewLinkBranch
  }
  const rename = (checkout = user) =>
    maybeAutoRenameBranchOnFirstWork(
      {
        paneKey: '',
        worktreeId: `repo::${checkout}`,
        tabId: undefined,
        state: 'working',
        prompt: 'fix the login redirect',
        assistantMessage: undefined,
        agentType: undefined,
        isReplay: false
      },
      deps
    )
  /** A teammate publishes `branch`, and the user's clone fetches it without a local branch. */
  const teammatePublishes = async (branch: string) => {
    const teammate = await clone(root, 'teammate')
    git(teammate, 'checkout', '-q', '-b', branch)
    git(teammate, 'commit', '-q', '--allow-empty', '-m', 'teammate work')
    git(teammate, 'push', '-q', 'origin', branch)
    git(user, 'fetch', '-q', 'origin')
  }
  return {
    user,
    saved,
    rename,
    teammatePublishes,
    branch: () => git(user, 'branch', '--show-current')
  }
}

beforeEach(() => {
  resetFirstWorkBranchRenameState()
  duringGeneration.mockReset()
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('first-work branch rename against fetched remote branches', () => {
  it("skips a name a teammate already pushed, so Orca's first push succeeds", async () => {
    const repo = await setUp()
    await repo.teammatePublishes('fix-login-redirect')

    await repo.rename()

    expect(repo.branch()).toBe('fix-login-redirect-2')
    await expect(gitPush(repo.user)).resolves.toBeUndefined()
    expect(git(repo.user, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe(
      'origin/fix-login-redirect-2'
    )
  })

  it('applies the same check to a prefixed name', async () => {
    const repo = await setUp({ branchPrefix: 'custom', branchPrefixCustom: 'og' })
    await repo.teammatePublishes('og/fix-login-redirect')

    await repo.rename()

    expect(repo.branch()).toBe('og/fix-login-redirect-2')
  })

  it('can still push when a teammate publishes the prefix after workspace creation', async () => {
    const repo = await setUp({ branchPrefix: 'custom', branchPrefixCustom: 'team' })
    git(repo.user, 'branch', '-m', 'team/nautilus')
    await repo.teammatePublishes('team')

    await repo.rename()

    expect(repo.branch()).toBe('team-fix-login-redirect')
    await expect(gitPush(repo.user)).resolves.toBeUndefined()
  })

  it('keeps the plain name when no remote branch has it', async () => {
    const repo = await setUp()

    await repo.rename()

    expect(repo.branch()).toBe('fix-login-redirect')
    expect(repo.saved.displayName).toBe('Fix login redirect')
    await expect(gitPush(repo.user)).resolves.toBeUndefined()
  })

  it('renames every workspace when several in one repository start together', async () => {
    const repo = await setUp()
    const checkouts = ['clownfish', 'seahare', 'bullhead', 'swordtail'].map((name) => {
      const checkout = path.join(path.dirname(repo.user), name)
      git(repo.user, 'worktree', 'add', '-q', '--no-track', '-b', name, checkout, 'origin/main')
      return checkout
    })

    await Promise.all(checkouts.map((checkout) => repo.rename(checkout)))

    expect(checkouts.map((checkout) => git(checkout, 'branch', '--show-current')).sort()).toEqual([
      'fix-login-redirect',
      'fix-login-redirect-2',
      'fix-login-redirect-3',
      'fix-login-redirect-4'
    ])
  })

  it('saves the name when another process holds the Git config lock', async () => {
    const repo = await setUp()
    git(repo.user, 'branch', 'fix-login-redirect', 'origin/main')
    git(repo.user, 'config', 'branch.nautilus.base', 'origin/main')
    await fs.writeFile(path.join(repo.user, '.git', 'config.lock'), '')

    await repo.rename()

    expect(repo.branch()).toBe('fix-login-redirect-2')
    expect(repo.saved.displayName).toBe('Fix login redirect 2')
  })

  it('gives the branch the title already shown when a failed rename is retried', async () => {
    const repo = await setUp()
    const refLock = path.join(repo.user, '.git', 'refs', 'heads', 'nautilus.lock')
    await fs.writeFile(refLock, '')
    await repo.rename()
    expect(repo.branch()).toBe('nautilus')
    expect(repo.saved.displayName).toBe('Fix login redirect')
    repo.saved.reviewLinkBranch = 'nautilus'

    await fs.rm(refLock)
    clearFirstWorkAutomaticPause(`repo::${repo.user}`)
    git(repo.user, 'branch', 'fix-login-redirect', 'origin/main')
    await repo.rename()

    expect(duringGeneration).toHaveBeenCalledTimes(1)
    expect(repo.branch()).toBe('fix-login-redirect-2')
    expect(repo.saved.displayName).toBe('Fix login redirect 2')
    // Left behind, the next start would take the rename for a switch and unlink the review.
    expect(repo.saved.reviewLinkBranch).toBe('fix-login-redirect-2')
  })

  it.skipIf(process.platform === 'win32')(
    'keeps the review on the branch name macOS Git stored for a separate-accent prefix',
    async () => {
      const repo = await setUp({ branchPrefix: 'custom', branchPrefixCustom: 'cafe\u0301' })
      await useMacGitNames(path.dirname(repo.user))
      repo.saved.reviewLinkBranch = 'nautilus'

      await repo.rename()

      expect(repo.branch()).toBe('caf\u00e9/fix-login-redirect')
      expect(repo.saved.reviewLinkBranch).toBe('caf\u00e9/fix-login-redirect')
    }
  )

  it('leaves the name alone when the branch is switched while a name is generated', async () => {
    const repo = await setUp()
    duringGeneration.mockImplementation(() => git(repo.user, 'checkout', '-q', '-b', 'my-feature'))

    await repo.rename()

    expect(repo.branch()).toBe('my-feature')
    expect(repo.saved).toEqual({ displayName: 'nautilus', pendingFirstAgentMessageRename: true })
  })

  it('keeps a creature name the user picks while the branch name is generated', async () => {
    const repo = await setUp()
    duringGeneration.mockImplementation(() => {
      Object.assign(repo.saved, { displayName: 'Clownfish', pendingFirstAgentMessageRename: false })
    })

    await repo.rename()

    expect(repo.branch()).toBe('fix-login-redirect')
    expect(repo.saved.displayName).toBe('Clownfish')
  })

  it('adds a suffix when a pushed branch uses the name as a folder', async () => {
    const repo = await setUp()
    await repo.teammatePublishes('fix-login-redirect/part-1')

    await repo.rename()

    expect(repo.branch()).toBe('fix-login-redirect-2')
  })

  it('still adds a suffix for a local branch of the name', async () => {
    const repo = await setUp()
    git(repo.user, 'branch', 'fix-login-redirect', 'origin/main')

    await repo.rename()

    expect(repo.branch()).toBe('fix-login-redirect-2')
  })

  it('fails instead of calling a pushed name free when the remotes cannot be listed', async () => {
    const repo = await setUp()
    await repo.teammatePublishes('fix-login-redirect')
    const exec = async (args: string[]) => {
      if (args[0] === 'remote') {
        throw new Error('fatal: unable to read config')
      }
      return { stdout: git(repo.user, ...args) }
    }

    await expect(
      resolveUniqueBranchName(
        exec,
        [],
        'fix-login-redirect',
        (leaf) => leaf,
        'nautilus',
        'publishable'
      )
    ).rejects.toThrow()
  })
})
