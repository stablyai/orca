import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Broker } from '../../broker'
import { BrokerWaitsError } from '../../broker/broker-waits-error'
import type { RunnerHost, RunOutcome, RunRequest, RunSession } from '../../contracts'
import { execProcess, type Exec } from './orca-cli'
import { createOrcaRunnerWith } from './orca-runner'

let root: string
let repo: string
let checkout: string
let terminal: Record<string, unknown> | null
let agentState: string
let agentFields: Record<string, unknown>
let orcaCalls: string[][]

function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
  return execFileSync('git', [...identity, ...args], { cwd, encoding: 'utf8' }).trim()
}

/** Real git; only the Orca CLI is replaced. */
const exec: Exec = async (program, args, cwd) => {
  if (program === 'git') {
    return execProcess(program, args, cwd)
  }
  orcaCalls.push(args)
  const command = `${args[0]} ${args[1]}`
  const worktree = { id: 'w1', path: checkout, branch: 'refs/heads/work' }
  const results: Record<string, unknown> = {
    'repo add': {},
    'worktree list': { worktrees: [] },
    'worktree create': { worktree },
    'agent launch': {
      outcome: { kind: 'terminal', handle: 'h1', paneKey: 't:l' },
      worktreeId: 'w1'
    },
    'terminal list': { terminals: terminal ? [terminal] : [], truncated: false },
    'terminal close': {},
    'worktree rm': {},
    'worktree ps': {
      worktrees: [
        {
          worktreeId: 'w1',
          agents: [{ paneKey: 'p', address: 'h1', state: agentState, prompt: 'x', ...agentFields }]
        }
      ]
    }
  }
  return { code: 0, stdout: JSON.stringify({ ok: true, result: results[command] }) }
}

const runner = (run: Exec = exec) => {
  const options = { orcaRunner: { stateDir: join(root, 'state'), pollMs: 5 } }
  const config = { dsn: '', host: '127.0.0.1', port: 0, runner: 'orca' as const, options }
  return createOrcaRunnerWith({ config, definitions: { enabled: async () => [] } }, run)
}

function request(overrides: Partial<RunRequest> = {}): RunRequest {
  const ticket: RunRequest['ticket'] = {
    id: 't1',
    number: 1,
    projectId: 'p1',
    title: '--force "$(boom)"',
    body: 'a; rm -rf /',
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
    claimNumber: 1,
    holdsClaim: async () => true,
    ...overrides
  }
}

const remoteHasBranch = () => git(repo, 'ls-remote', 'origin', 'refs/heads/work') !== ''
const ran = (command: string) => orcaCalls.some((args) => `${args[0]} ${args[1]}` === command)

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-runner-'))
  repo = join(root, 'repo')
  checkout = join(root, 'checkout')
  git(root, 'init', '--bare', '-b', 'main', 'remote.git')
  git(root, 'clone', join(root, 'remote.git'), repo)
  // The runner's own merge needs one, and Linux makes none up.
  git(repo, 'config', 'user.name', 't')
  git(repo, 'config', 'user.email', 't@example.invalid')
  git(repo, 'commit', '--allow-empty', '-m', 'first')
  git(repo, 'push', 'origin', 'HEAD:main')
  git(repo, 'worktree', 'add', '-b', 'work', checkout)
  git(checkout, 'commit', '--allow-empty', '-m', 'agent work')
  terminal = { handle: 'h1', worktreeId: 'w1', connected: true }
  agentState = 'working'
  agentFields = {}
  orcaCalls = []
})

afterEach(() => {
  vi.restoreAllMocks()
  return rm(root, { recursive: true, force: true })
})

describe('a permission prompt', () => {
  const blocked = (toolInput: string) => {
    agentState = 'blocked'
    agentFields = { toolName: 'Bash', toolInput }
  }
  let now: number
  const at = (time: string) => (now = Date.parse(`2026-01-01T${time}Z`))

  /** Follows a run; each call gives how it ended, or null if a poll of the current state went by. */
  const follow = (host: RunnerHost, session: RunSession) => {
    let ended: RunOutcome | null = null
    void host.outcome(session).then((outcome) => (ended = outcome))
    return async () => {
      const polls = () => orcaCalls.filter((args) => args[1] === 'ps').length
      const before = polls()
      await vi.waitFor(() => expect(ended !== null || polls() >= before + 2).toBe(true), 10_000)
      return ended
    }
  }

  beforeEach(() => {
    at('00:00:00')
    vi.spyOn(Date, 'now').mockImplementation(() => now)
  })

  it('ends the run only after three minutes on the same prompt', async () => {
    const host = runner()
    const poll = follow(host, await host.start(request()))
    blocked('cat <<EOF')
    expect(await poll()).toBeNull()
    at('00:02:59')
    expect(await poll()).toBeNull()
    blocked('git push')
    expect(await poll()).toBeNull()
    at('00:05:58')
    expect(await poll()).toBeNull()
    at('00:05:59')
    expect(await poll()).toMatchObject({ kind: 'blocked', question: 'Allow Bash: git push?' })
  })

  it('lets the run go on and deliver when the prompt clears by itself', async () => {
    const host = runner()
    const poll = follow(host, await host.start(request()))
    blocked('cat <<EOF')
    expect(await poll()).toBeNull()
    at('00:02:00')
    agentState = 'working'
    expect(await poll()).toBeNull()
    at('00:04:00')
    blocked('cat <<EOF')
    expect(await poll()).toBeNull()
    agentState = 'done'
    expect(await poll()).toMatchObject({ kind: 'done' })
    expect(remoteHasBranch()).toBe(true)
  })

  it('keeps its period across an engine restart', async () => {
    let killed = false
    const before = runner((...call) => (killed ? new Promise(() => {}) : exec(...call)))
    const session = await before.start(request())
    blocked('cat <<EOF')
    expect(await follow(before, session)()).toBeNull()
    killed = true
    at('00:02:00')
    const after = runner()
    const restarted = follow(after, (await after.adopt!(request()))!)
    expect(await restarted()).toBeNull()
    at('00:03:00')
    expect(await restarted()).toMatchObject({ kind: 'blocked' })
  })
})

describe('orca runner', () => {
  it.each([
    [{ toolName: 'AskUserQuestion', toolInput: 'Which region?' }, 'Which region?'],
    [{}, undefined]
  ])('never takes failed command output for the question (%o)', async (pending, question) => {
    const session = await runner().start(request())
    agentState = 'waiting'
    agentFields = { lastAssistantMessage: 'Exit code 1\nzsh: no matches found: *.ts', ...pending }
    const outcome = await runner().outcome(session)
    expect(outcome).toMatchObject({ kind: 'blocked', cost: 0, reason: 'needs input', question })
  })

  it('reports dead only on proof, and never removes a workspace it cannot tell about', async () => {
    const session = await runner().start(request())
    expect(await runner().state(session)).toBe('live')
    for (const unproven of [
      null,
      { handle: 'h1', worktreeId: 'w1', connected: false },
      { handle: 'h1', worktreeId: 'w1', connected: false, exitCause: { kind: 'unknown' } }
    ]) {
      terminal = unproven
      expect(await runner().state(session)).toBe('cannot-tell')
      await runner().cleanup(session)
    }
    await expect(runner().start(request({ claimNumber: 2 }))).rejects.toThrow('cannot-tell')
    expect(ran('worktree rm')).toBe(false)
    terminal = { handle: 'h1', worktreeId: 'w1', connected: false, verdict: 'unverifiable' }
    expect(await runner().state(session)).toBe('cannot-tell')
    terminal = { handle: 'h1', worktreeId: 'w1', connected: false, verdict: 'exited' }
    expect(await runner().state(session)).toBe('dead')
    terminal = { handle: 'h1', worktreeId: 'w1', connected: false, exitCause: { kind: 'exited' } }
    expect(await runner().state(session)).toBe('dead')
  })

  it('stops the agent whose handle an Orca restart reissued', async () => {
    const session = await runner().start(request())
    terminal = { handle: 'h2', worktreeId: 'w1', tabId: 't', leafId: 'l', connected: false }
    await runner().stop(session)
    expect(orcaCalls).toContainEqual(['terminal', 'close', '--terminal=h2', '--json'])
    expect(await runner().state(session)).toBe('dead')
  })

  it('pushes only while the claim is held', async () => {
    let held = true
    const host = runner()
    const session = await host.start(request({ holdsClaim: async () => held }))
    held = false
    agentState = 'done'
    expect((await host.outcome(session)).kind).toBe('unknown')
    expect(remoteHasBranch()).toBe(false)
    const next = await host.start(request({ claimNumber: 2 }))
    expect((await host.outcome(next)).kind).toBe('done')
    expect(remoteHasBranch()).toBe(true)
  })

  it('keeps uncommitted or unpushed work, then removes a pushed worktree without force', async () => {
    const session = await runner().start(request())
    await runner().stop(session)
    await runner().cleanup(session)
    git(checkout, 'push', 'origin', 'work')
    await writeFile(join(checkout, 'draft'), 'unsaved')
    await runner().cleanup(session)
    expect(ran('worktree rm')).toBe(false)
    expect(await readFile(join(checkout, 'draft'), 'utf8')).toBe('unsaved')
    await rm(join(checkout, 'draft'))
    await runner().cleanup(session)
    expect(orcaCalls).toContainEqual(['worktree', 'rm', '--worktree=id:w1', '--json'])
  })

  it.each([
    {
      name: 'an edit hidden from git status',
      reason: 'it has files hidden from git status',
      arrange: async () => {
        await writeFile(join(checkout, 'config'), 'a')
        git(checkout, 'add', 'config')
        git(checkout, 'commit', '-m', 'config')
        git(checkout, 'push', 'origin', 'work')
        git(checkout, 'update-index', '--assume-unchanged', 'config')
        await writeFile(join(checkout, 'config'), 'local only')
      }
    },
    {
      name: 'unpushed commits on the ticket branch that HEAD has left',
      reason: 'it has unpushed commits',
      arrange: async () => {
        git(checkout, 'checkout', '--detach', 'origin/main')
      }
    },
    {
      name: 'a checkout git cannot read',
      reason: 'git could not check it',
      arrange: async () => {
        git(checkout, 'push', 'origin', 'work')
        await rm(join(checkout, '.git'))
      }
    }
  ])('keeps and explains $name', async ({ reason, arrange }) => {
    const session = await runner().start(request())
    await runner().stop(session)
    await arrange()
    expect(await runner().cleanup(session)).toBe(reason)
    expect(ran('worktree rm')).toBe(false)
  })

  it('settles every session that shared a removed worktree', async () => {
    const first = await runner().start(request())
    await runner().stop(first)
    const second = await runner().start(request({ claimNumber: 2 }))
    await runner().stop(second)
    git(checkout, 'push', 'origin', 'work')
    expect(await runner().cleanup(first)).toBeNull()
    expect(ran('worktree rm')).toBe(true)
    expect(await runner().sessions()).toEqual([])
  })

  it('never removes a folder workspace and passes ticket text as one argument', async () => {
    const session = await runner().start(
      request({ project: { id: 'p2', name: 'f', repo: null, folder: root } })
    )
    const launch = orcaCalls.find((args) => args[1] === 'launch')
    expect(launch).toContainEqual(
      expect.stringMatching(/^--prompt=Step: build\n\n--force "\$\(boom\)"\n\na; rm -rf \/\n/)
    )
    const settings = join(root, '.claude/settings.local.json')
    expect(await readFile(settings, 'utf8')).toContain('secret-guard.mjs')
    await runner().stop(session)
    await runner().cleanup(session)
    await expect(readFile(settings, 'utf8')).rejects.toThrow('ENOENT')
    expect(ran('worktree rm')).toBe(false)
    expect(await runner().sessions()).toEqual([])
  })
})

describe('while Quibo reaches GitHub for the engine', () => {
  let appIsOpen: boolean
  /** Does what the app does, with the real git of this test instead of a credential. */
  const broker: Broker = {
    isOn: async () => true,
    run: async (_scope, operation) => {
      if (!appIsOpen) {
        throw new BrokerWaitsError()
      }
      return operation.kind === 'launch'
        ? {
            ok: true,
            output: JSON.stringify({
              handle: 'h1',
              worktreeId: 'w1',
              prompt: { outcome: 'handed-to-terminal' }
            })
          }
        : { ok: false, output: 'not asked in this test' }
    },
    execFor: async (own) => async (program, args, cwd) => {
      if (args[0] === 'push' && !appIsOpen) {
        throw new BrokerWaitsError()
      }
      return own(program, args, cwd)
    },
    status: async () => ({ enabled: true, machineId: null, unsupported: null }),
    take: async () => null,
    check: async () => ({ ok: true, output: '' }),
    answerAgent: async () => ({ ok: true, output: '' })
  }
  const guarded = (run: Exec = exec) => {
    const options = { orcaRunner: { stateDir: join(root, 'state'), pollMs: 5 } }
    const config = { dsn: '', host: '127.0.0.1', port: 0, runner: 'orca' as const, options }
    return createOrcaRunnerWith({ config, definitions: { enabled: async () => [] }, broker }, run)
  }

  it('keeps a finished run while the app is closed, over a restart, and delivers it after', async () => {
    appIsOpen = true
    const waiting = vi.fn(async () => {})
    const step = { name: 'review', needsApproval: false, verdict: true as const }
    const asked = request({ step, reportWaiting: waiting })
    const session = await guarded().start(asked)
    expect(ran('agent launch')).toBe(false)
    const commit = git(checkout, 'rev-parse', 'HEAD')
    git(repo, 'commit', '--allow-empty', '-m', 'main moved on')
    git(repo, 'push', 'origin', 'HEAD:main')
    appIsOpen = false
    agentState = 'done'
    agentFields = { lastAssistantMessage: 'All done' }
    let ended: RunOutcome | null = null
    let killed = false
    const before = guarded((...call) => (killed ? new Promise(() => {}) : exec(...call)))
    await before.adopt!(asked)
    void before.outcome(session).then((outcome) => (ended = outcome))
    await vi.waitFor(() => expect(waiting.mock.calls.length).toBeGreaterThan(1), 10_000)
    expect(ended).toBeNull()
    expect(remoteHasBranch()).toBe(false)
    killed = true
    // The app forgot the agent when it was closed.
    agentState = 'working'
    terminal = { handle: 'h1', worktreeId: 'w1', connected: false, exitCause: { kind: 'exited' } }
    const after = guarded()
    await after.adopt!(asked)
    appIsOpen = true
    expect(await after.outcome(session)).toMatchObject({
      kind: 'done',
      summary: 'All done',
      commit
    })
    expect(remoteHasBranch()).toBe(true)
  })
})
