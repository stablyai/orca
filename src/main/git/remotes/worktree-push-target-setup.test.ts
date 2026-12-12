import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  configureCreatedWorktreePushTargetWithExec,
  prepareWorktreePushTargetWithExec
} from './worktree-push-target-setup'
import type { GitRemoteExec } from './worktree-push-target-cleanup'

function fakeGit(remotes: Record<string, string>): { execGit: GitRemoteExec; calls: string[][] } {
  const calls: string[][] = []
  const execGit: GitRemoteExec = async (args) => {
    calls.push(args)
    if (args[0] === 'remote' && args[1] === '-v') {
      const stdout = Object.entries(remotes)
        .map(([name, url]) => `${name}\t${url} (fetch)\n${name}\t${url} (push)`)
        .join('\n')
      return { stdout }
    }
    if (args[0] === 'remote' && args.length === 1) {
      return { stdout: Object.keys(remotes).join('\n') }
    }
    return { stdout: '' }
  }
  return { execGit, calls }
}

const notAuthenticated = async (): Promise<boolean> => false

function addedRemote(calls: string[][]): string[] | undefined {
  return calls.find((args) => args[0] === 'remote' && args[1] === 'add')
}

describe('prepareWorktreePushTargetWithExec fork remote hosts', () => {
  it('adds a GHES fork remote on the host the repo already uses', async () => {
    const { execGit, calls } = fakeGit({ origin: 'git@ghe.example.com:org/app.git' })
    const target = { remoteName: 'pr-fork-app', branchName: 'feature' }
    const prepared = await prepareWorktreePushTargetWithExec(
      execGit,
      '/repo',
      { ...target, remoteUrl: 'git@ghe.example.com:fork/app.git' },
      () => false,
      notAuthenticated
    )
    expect(prepared).toMatchObject({ remoteName: 'pr-fork-app', remoteCreated: true })
    expect(addedRemote(calls)?.at(-1)).toBe('git@ghe.example.com:fork/app.git')
  })

  it('reuses an equivalent GHES remote written in another URL form', async () => {
    const { execGit, calls } = fakeGit({
      origin: 'https://ghe.example.com/org/app.git',
      fork: 'git@GHE.example.com:Fork/App'
    })
    const prepared = await prepareWorktreePushTargetWithExec(
      execGit,
      '/repo',
      {
        remoteName: 'pr-fork-app',
        branchName: 'feature',
        remoteUrl: 'https://ghe.example.com/fork/app.git'
      },
      () => false,
      notAuthenticated
    )
    expect(prepared.remoteName).toBe('fork')
    expect(addedRemote(calls)).toBeUndefined()
  })

  it('does not reuse a same-named repo on another host', async () => {
    const { execGit, calls } = fakeGit({
      origin: 'https://ghe.example.com/org/app.git',
      fork: 'https://github.com/fork/app.git'
    })
    await prepareWorktreePushTargetWithExec(
      execGit,
      '/repo',
      {
        remoteName: 'pr-fork-app',
        branchName: 'feature',
        remoteUrl: 'https://ghe.example.com/fork/app.git'
      },
      () => false,
      notAuthenticated
    )
    expect(addedRemote(calls)?.at(-1)).toBe('https://ghe.example.com/fork/app.git')
  })

  it('refuses to add a remote on a host the repo does not use', async () => {
    const { execGit, calls } = fakeGit({ origin: 'https://ghe.example.com/org/app.git' })
    await expect(
      prepareWorktreePushTargetWithExec(
        execGit,
        '/repo',
        {
          remoteName: 'pr-fork-app',
          branchName: 'feature',
          remoteUrl: 'https://attacker.example.net/fork/app.git'
        },
        () => false,
        notAuthenticated
      )
    ).rejects.toThrow('Invalid PR push target remote URL.')
    expect(addedRemote(calls)).toBeUndefined()
  })

  it('adds a fork remote on a gh-authenticated host hidden behind an SSH Host alias', async () => {
    const { execGit, calls } = fakeGit({ origin: 'git@ghe-alias:org/app.git' })
    const checkedHosts: string[] = []
    await prepareWorktreePushTargetWithExec(
      execGit,
      '/repo',
      {
        remoteName: 'pr-fork-app',
        branchName: 'feature',
        remoteUrl: 'git@ghe.example.com:fork/app.git'
      },
      () => false,
      async (host) => {
        checkedHosts.push(host)
        return host === 'ghe.example.com'
      }
    )
    expect(checkedHosts).toEqual(['ghe.example.com'])
    expect(addedRemote(calls)?.at(-1)).toBe('git@ghe.example.com:fork/app.git')
  })
})

describe('configureCreatedWorktreePushTargetWithExec (real Git)', () => {
  const execFileAsync = promisify(execFile)
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createRepo() {
    const root = mkdtempSync(join(tmpdir(), 'orca-push-target-setup-'))
    tempPaths.push(root)
    const repoPath = join(root, 'repo')
    const env = {
      ...process.env,
      HOME: root,
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1'
    }
    const git = (...args: string[]): string =>
      execFileSync('git', args, {
        cwd: repoPath,
        encoding: 'utf8',
        env,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    execFileSync('git', ['init', '-q', '-b', 'main', repoPath], { env })
    git('config', 'user.name', 'Orca Test')
    git('config', 'user.email', 'orca@example.test')
    git('commit', '-q', '--allow-empty', '-m', 'init')
    git('remote', 'add', 'origin', join(root, 'origin.git'))
    git('branch', 'feat')
    const execGit: GitRemoteExec = async (args, cwd) => {
      const { stdout, stderr } = await execFileAsync('git', args, { cwd, env, encoding: 'utf8' })
      return { stdout, stderr }
    }
    return { git, execGit, repoPath }
  }

  const target = { remoteName: 'origin', branchName: 'feat' }

  it('tracks the branch once the remote-tracking ref exists', async () => {
    const { git, execGit, repoPath } = createRepo()
    git('update-ref', 'refs/remotes/origin/feat', 'HEAD')

    await expect(
      configureCreatedWorktreePushTargetWithExec(execGit, repoPath, 'feat', target)
    ).resolves.toEqual(target)
    expect(git('rev-parse', '--abbrev-ref', 'feat@{upstream}').trim()).toBe('origin/feat')
  })

  it('leaves the branch untracked when the remote branch was never fetched', async () => {
    const { git, execGit, repoPath } = createRepo()

    await expect(
      configureCreatedWorktreePushTargetWithExec(execGit, repoPath, 'feat', target)
    ).resolves.toEqual(target)
    expect(() => git('rev-parse', '--abbrev-ref', 'feat@{upstream}')).toThrow()
  })
})
