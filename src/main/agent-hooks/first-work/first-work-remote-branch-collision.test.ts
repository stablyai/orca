import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gitPush } from '../../git/remotes/remote'
import { resolveUniqueBranchName } from '../../git/worktrees/checkout/branch-rename'
import {
  maybeAutoRenameBranchOnFirstWork,
  resetFirstWorkBranchRenameState,
  type FirstWorkBranchRenameDeps
} from './first-work-branch-rename'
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
  const worktreeId = `repo::${user}`
  const saved = { displayName: 'nautilus', pendingFirstAgentMessageRename: true }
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
    setTaskFolderMembers: () => {}
  }
  const rename = () =>
    maybeAutoRenameBranchOnFirstWork(
      {
        paneKey: '',
        worktreeId,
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
