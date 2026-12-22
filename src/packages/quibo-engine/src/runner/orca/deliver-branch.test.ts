import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunRequest } from '../../contracts'
import { execProcess, type Exec } from './orca-cli'
import { createOrcaRunnerWith } from './orca-runner'

const GITHUB_URL = 'https://github.com/acme/app.git'
const BRANCH = 'quibo/ticket-1-t1'

let root: string
let repo: string
let worktrees: { id: string; path: string; branch: string }[]
let terminalOpen: boolean
let ghCalls: string[][]
let prBody: string
let openPullRequests: { number: number; url: string }[]

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

const flag = (args: string[], name: string) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3)

/** Real git; Orca, gh and pnpm are fakes. Orca suffixes a taken branch name, as it really does. */
const exec: Exec = async (program, args, cwd) => {
  const reply = (result: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, result }) })
  if (program === 'git') {
    return execProcess(program, args, cwd)
  }
  if (program === 'pnpm') {
    await writeFile(join(cwd!, 'bundle.txt'), await readFile(join(cwd!, 'source.txt'), 'utf8'))
    return { code: 0, stdout: '' }
  }
  if (program === 'gh') {
    ghCalls.push(args)
    if (args[1] === 'list') {
      return { code: 0, stdout: JSON.stringify(openPullRequests) }
    }
    prBody = await readFile(flag(args, 'body-file')!, 'utf8')
    return { code: 0, stdout: 'https://github.com/acme/app/pull/7\n' }
  }
  const command = `${args[0]} ${args[1]}`
  if (command === 'worktree create') {
    const wanted = flag(args, 'branch')!
    const taken = git(repo, 'branch', '--list', wanted) !== ''
    const branch = taken ? `${wanted}-2` : wanted
    const path = join(root, `checkout-${worktrees.length}`)
    git(repo, 'worktree', 'add', '-b', branch, path, flag(args, 'base-branch') ?? 'origin/main')
    const worktree = { id: `w${worktrees.length}`, path, branch: `refs/heads/${branch}` }
    worktrees.push(worktree)
    return reply({ worktree })
  }
  if (command === 'worktree rm') {
    const id = flag(args, 'worktree')!.slice(3)
    git(repo, 'worktree', 'remove', worktrees.find((entry) => entry.id === id)!.path)
    worktrees = worktrees.filter((entry) => entry.id !== id)
    return reply({})
  }
  if (command === 'agent launch') {
    terminalOpen = true
    const worktreeId = flag(args, 'worktree')!.slice(3)
    return reply({ outcome: { handle: 'h1', paneKey: 't:l' }, worktreeId })
  }
  if (command === 'terminal close') {
    terminalOpen = false
  }
  const latest = worktrees.at(-1)
  const results: Record<string, unknown> = {
    'worktree list': { worktrees },
    'terminal list': {
      terminals: terminalOpen ? [{ handle: 'h1', worktreeId: latest?.id, connected: true }] : [],
      truncated: false
    },
    'worktree ps': {
      worktrees: latest
        ? [
            {
              worktreeId: latest.id,
              agents: [
                { paneKey: 'p', address: 'h1', state: 'done', lastAssistantMessage: 'Did it' }
              ]
            }
          ]
        : []
    }
  }
  return reply(results[command] ?? {})
}

const runner = () => {
  const options = { orcaRunner: { stateDir: join(root, 'state'), pollMs: 5 } }
  const config = { dsn: '', host: '127.0.0.1', port: 0, runner: 'orca' as const, options }
  return createOrcaRunnerWith({ config, definitions: { enabled: async () => [] } }, exec)
}

function request(claimNumber: number): RunRequest {
  return {
    ticket: {
      id: 't1',
      number: 1,
      projectId: 'p1',
      title: 'Q-376: Open the PR',
      body: '',
      status: 'running',
      priority: 0,
      version: 1,
      workflowName: null,
      reason: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    },
    project: { id: 'p1', name: 'p', repo, folder: null },
    step: { name: 'build', needsApproval: false },
    claimNumber,
    holdsClaim: async () => true
  }
}

async function commitOnMain(source: string) {
  await writeFile(join(repo, 'source.txt'), source)
  git(repo, 'commit', '-am', `source ${source}`)
  git(repo, 'push', 'origin', 'HEAD:main')
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'deliver-branch-'))
  repo = join(root, 'repo')
  const remote = join(root, 'remote.git')
  git(root, 'init', '--bare', '-b', 'main', remote)
  git(root, 'clone', remote, repo)
  for (const [key, value] of [
    ['user.name', 't'],
    ['user.email', 't@example.invalid'],
    // GitHub's URL is configured, while every fetch and push reaches the local remote.
    [`url.${remote}.insteadOf`, GITHUB_URL],
    ['remote.origin.url', GITHUB_URL]
  ]) {
    git(repo, 'config', key, value)
  }
  const manifest = { scripts: { 'generate:quibo-factory-core': 'build' } }
  await writeFile(join(repo, 'package.json'), JSON.stringify(manifest))
  await writeFile(join(repo, 'bundle.txt'), 'v1')
  await writeFile(join(repo, 'source.txt'), 'v1')
  git(repo, 'add', '.')
  git(repo, 'commit', '-m', 'first')
  git(repo, 'push', 'origin', 'HEAD:main')
  worktrees = []
  terminalOpen = false
  ghCalls = []
  prBody = ''
  openPullRequests = []
})

afterEach(() => rm(root, { recursive: true, force: true }))

describe('delivering a finished ticket branch', () => {
  it('merges main, regenerates bundles, pushes and opens one pull request that it never merges', async () => {
    const host = runner()
    const session = await host.start(request(1))
    git(session.workspacePath!, 'commit', '--allow-empty', '-m', 'agent work')
    await commitOnMain('v2')

    const outcome = await host.outcome(session)

    expect(outcome).toMatchObject({
      kind: 'done',
      cost: 0,
      summary: 'Did it\n\nPull request: https://github.com/acme/app/pull/7'
    })
    expect(ghCalls.at(-1)).toEqual([
      'pr',
      'create',
      '-R',
      'acme/app',
      '--base=main',
      `--head=${BRANCH}`,
      '--title=Q-376: Open the PR',
      expect.stringMatching(/^--body-file=/)
    ])
    expect(prBody).toBe('Did it')
    expect(ghCalls.some((args) => args.includes('merge'))).toBe(false)
    git(repo, 'fetch', 'origin')
    git(repo, 'merge-base', '--is-ancestor', 'origin/main', `origin/${BRANCH}`)
    expect(git(repo, 'show', `origin/${BRANCH}:bundle.txt`)).toBe('v2')
  })

  it('continues the pushed branch and its open pull request when a cleaned-up ticket is relaunched', async () => {
    const host = runner()
    const first = await host.start(request(1))
    git(first.workspacePath!, 'commit', '--allow-empty', '-m', 'first run')
    await host.outcome(first)
    await host.stop(first)
    expect(await host.cleanup(first)).toBeNull()
    expect(worktrees).toEqual([])
    const firstRun = git(repo, 'rev-parse', `origin/${BRANCH}`)
    openPullRequests = [{ number: 7, url: 'https://github.com/acme/app/pull/7' }]
    ghCalls = []

    const relaunched = runner()
    const second = await relaunched.start(request(2))

    expect(git(second.workspacePath!, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(BRANCH)
    expect(git(second.workspacePath!, 'rev-parse', 'HEAD')).toBe(firstRun)
    expect(git(repo, 'branch', '--list', `${BRANCH}-2`)).toBe('')
    git(second.workspacePath!, 'commit', '--allow-empty', '-m', 'second run')
    const outcome = await relaunched.outcome(second)
    expect(outcome.kind === 'done' && outcome.summary).toContain('/pull/7')
    expect(ghCalls.map((args) => args[1])).toEqual(['list'])
    expect(git(repo, 'ls-remote', 'origin', `refs/heads/${BRANCH}-2`)).toBe('')
  })

  it('works on commits others pushed to the branch when a step runs again', async () => {
    const host = runner()
    const first = await host.start({ ...request(1), round: 1 })
    git(first.workspacePath!, 'commit', '--allow-empty', '-m', 'first round')
    const outcome = await host.outcome(first)
    const pushed = git(repo, 'ls-remote', 'origin', `refs/heads/${BRANCH}`).split('\t')[0]
    expect(outcome).toMatchObject({ kind: 'done', delivered: pushed })

    git(repo, 'fetch', 'origin')
    git(repo, 'checkout', '--detach', `origin/${BRANCH}`)
    git(repo, 'commit', '--allow-empty', '-m', 'by a person')
    git(repo, 'push', 'origin', `HEAD:${BRANCH}`)
    const theirs = git(repo, 'rev-parse', 'HEAD')

    const second = await host.start({ ...request(1), round: 2 })
    expect(git(second.workspacePath!, 'rev-parse', 'HEAD')).toBe(theirs)
  })
})
