import { describe, expect, it } from 'vitest'
import { prepareWorktreePushTargetWithExec } from './worktree-push-target-setup'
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
