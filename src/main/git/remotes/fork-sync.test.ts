import { beforeEach, expect, it, vi } from 'vitest'
import { gitSyncForkDefaultBranch } from './fork-sync'

const state = vi.hoisted(
  (): {
    remotes: Record<string, string>
    sshHostnames: Record<string, string>
    resolvedAliases: string[]
    pushes: string[][]
  } => ({ remotes: {}, sshHostnames: {}, resolvedAliases: [], pushes: [] })
)

vi.mock('../command-runner/git-exec-file', () => ({
  gitExecFileAsync: async (args: string[]) => {
    const [command, ...rest] = args
    if (command === 'remote' && rest[0] === '-v') {
      const stdout = Object.entries(state.remotes)
        .map(([name, url]) => `${name}\t${url} (fetch)\n${name}\t${url} (push)`)
        .join('\n')
      return { stdout, stderr: '' }
    }
    if (command === 'remote' && rest.length === 0) {
      return { stdout: Object.keys(state.remotes).join('\n'), stderr: '' }
    }
    if (command === 'remote' && rest[0] === 'get-url') {
      const name = rest[1] === '--' ? rest[2] : rest[1]
      return { stdout: `${state.remotes[name ?? '']}\n`, stderr: '' }
    }
    if (command === 'ls-remote') {
      return { stdout: 'ref: refs/heads/main\tHEAD\n', stderr: '' }
    }
    if (command === 'rev-parse') {
      const origin = rest[1]?.startsWith('refs/remotes/origin/')
      return { stdout: `${(origin ? 'a' : 'b').repeat(40)}\n`, stderr: '' }
    }
    if (command === 'rev-list') {
      return { stdout: '0\t3\n', stderr: '' }
    }
    if (command === 'push') {
      state.pushes.push(args)
    }
    return { stdout: '', stderr: '' }
  }
}))

vi.mock('../../github/repositories/github-ssh-host-alias-resolution', () => ({
  resolveSshConfigHostname: async (alias: string) => {
    state.resolvedAliases.push(alias)
    const hostname = state.sshHostnames[alias] ?? null
    return { hostname, resolved: hostname !== null }
  }
}))

beforeEach(() => {
  state.sshHostnames = { github: 'github.com', 'ghe-work': 'ghes.example.test' }
  state.resolvedAliases = []
  state.pushes = []
})

it.each([
  ['github:stablyai/orca', 'github.com', 'github'],
  ['ghe-work:stablyai/orca.git', 'ghes.example.test', 'ghe-work'],
  ['git@ghe-work:stablyai/orca.git', 'ghes.example.test', 'ghe-work']
])('syncs upstream %s through its SSH Host alias', async (upstream, host, alias) => {
  state.remotes = { origin: 'https://github.com/me/orca', upstream }

  const result = await gitSyncForkDefaultBranch('/repo', { owner: 'stablyai', repo: 'orca', host })

  expect(result).toMatchObject({ status: 'synced', behind: 3 })
  expect(state.resolvedAliases).toEqual([alias])
  expect(state.pushes).toHaveLength(1)
})

it('blocks a user-less SSH alias that expands to another host', async () => {
  state.remotes = { origin: 'https://github.com/me/orca', upstream: 'ghe-work:stablyai/orca' }

  const result = await gitSyncForkDefaultBranch('/repo', {
    owner: 'stablyai',
    repo: 'orca',
    host: 'github.com'
  })

  expect(result).toMatchObject({ status: 'blocked', reason: 'upstream-mismatch' })
  expect(state.pushes).toEqual([])
})

it('never runs ssh -G for an HTTPS upstream', async () => {
  state.remotes = {
    origin: 'https://github.com/me/orca',
    upstream: 'https://ghes.example.test/stablyai/orca'
  }

  const result = await gitSyncForkDefaultBranch('/repo', {
    owner: 'stablyai',
    repo: 'orca',
    host: 'github.com'
  })

  expect(result).toMatchObject({ status: 'blocked', reason: 'upstream-mismatch' })
  expect(state.resolvedAliases).toEqual([])
})
