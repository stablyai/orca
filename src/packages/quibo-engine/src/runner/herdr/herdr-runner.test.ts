import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunRequest } from '../../contracts'
import { execProcess, type HerdrExec } from './herdr-cli'
import { createHerdrRunnerWith } from './herdr-runner'

let root: string
let repo: string
let cwd: string
let agent: Record<string, string> | null
let paneOpen: boolean
let launches: number

function git(dir: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
  return execFileSync('git', [...identity, ...args], { cwd: dir, encoding: 'utf8' }).trim()
}

/** Real git; Herdr is this fake, so no Herdr binary or socket is ever reached. */
const exec: HerdrExec = async (program, args, dir) => {
  if (program === 'git') {
    return execProcess(program, args, dir)
  }
  const command = `${args[0]} ${args[1]}`
  if (command === 'workspace create') {
    cwd = args[args.indexOf('--cwd') + 1]
    paneOpen = true
  } else if (command === 'agent start') {
    launches += 1
    agent = { name: args[2], pane_id: 'w1:p1', agent_status: 'working', cwd }
  } else if (command === 'pane close') {
    paneOpen = false
    agent = null
  }
  const results: Record<string, unknown> = {
    'workspace create': { workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'w1:p1' } },
    'agent list': { agents: agent ? [agent] : [] },
    'pane list': { panes: paneOpen ? [{ pane_id: 'w1:p1', workspace_id: 'w1' }] : [] }
  }
  return { code: 0, stdout: JSON.stringify({ result: results[command] ?? {} }), stderr: '' }
}

/** A new one stands for a restarted engine. */
const runner = () => {
  const herdrRunner = { stateDir: join(root, 'state'), cliPath: join(root, 'no-herdr'), pollMs: 5 }
  const options = { herdrRunner }
  const config = { dsn: '', host: '127.0.0.1', port: 0, runner: 'herdr' as const, options }
  return createHerdrRunnerWith({ config, definitions: { enabled: async () => [] } }, exec)
}

function request(claimNumber = 1): RunRequest {
  const ticket: RunRequest['ticket'] = {
    id: 't1',
    number: 1,
    projectId: 'p1',
    title: 'work',
    body: '',
    status: 'running',
    priority: 0,
    version: 1,
    workflowName: null,
    reason: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z'
  }
  return {
    ticket,
    project: { id: 'p1', name: 'p', repo, folder: null },
    step: { name: 'build', needsApproval: false },
    claimNumber,
    holdsClaim: async () => true
  }
}

const pushedHead = () => git(repo, 'ls-remote', 'origin', 'refs/heads/*quibo*', 'refs/heads/*/*')

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'herdr-runner-'))
  repo = join(root, 'repo')
  git(root, 'init', '--bare', '-b', 'main', 'remote.git')
  git(root, 'clone', join(root, 'remote.git'), repo)
  git(repo, 'commit', '--allow-empty', '-m', 'first')
  git(repo, 'push', 'origin', 'HEAD:main')
  cwd = ''
  agent = null
  paneOpen = false
  launches = 0
})

afterEach(() => rm(root, { recursive: true, force: true }))

describe('herdr runner', () => {
  it('re-adopts a live agent after a restart and pushes what it finished', async () => {
    await runner().start(request())
    git(cwd, 'commit', '--allow-empty', '-m', 'agent work')
    const restarted = runner()
    const session = await restarted.adopt!(request())
    expect(await restarted.state(session!)).toBe('live')
    agent!.agent_status = 'done'
    expect((await restarted.outcome(session!)).kind).toBe('done')
    expect(pushedHead()).toContain(git(cwd, 'rev-parse', 'HEAD'))
    expect(launches).toBe(1)
  })

  it('returns the settled result after a restart without launching or pushing again', async () => {
    await runner().start(request())
    git(cwd, 'commit', '--allow-empty', '-m', 'agent work')
    agent!.agent_status = 'done'
    const first = await runner().outcome((await runner().adopt!(request()))!)
    const pushed = pushedHead()
    const again = await runner().adopt!(request())
    expect(await runner().outcome(again!)).toEqual(first)
    expect(pushedHead()).toBe(pushed)
    expect(launches).toBe(1)
    expect(
      await runner().adopt!({ ...request(), step: { name: 'next', needsApproval: false } })
    ).toBeNull()
  })

  it('reports dead only when its own pane is empty', async () => {
    const session = await runner().start(request())
    agent = null
    paneOpen = false
    expect(await runner().state(session)).toBe('cannot-tell')
    await expect(runner().start(request(2))).rejects.toThrow('cannot-tell')
    paneOpen = true
    expect(await runner().state(session)).toBe('dead')
    expect((await runner().outcome(session)).kind).toBe('crash')
  })

  it('keeps a worktree with unpushed work', async () => {
    const session = await runner().start(request())
    const settings = await readFile(join(cwd, '.claude/settings.local.json'), 'utf8')
    expect(settings).toContain('secret-guard.mjs')
    git(cwd, 'commit', '--allow-empty', '-m', 'agent work')
    await runner().stop(session)
    expect(await runner().cleanup(session)).toEqual(expect.any(String))
    await expect(stat(cwd)).resolves.toBeDefined()
    git(cwd, 'push', 'origin', 'HEAD')
    expect(await runner().cleanup(session)).toBeNull()
    await expect(stat(cwd)).rejects.toThrow()
  })
})
