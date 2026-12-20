import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createApprovalService } from '../approvals'
import { createBudgetService } from '../budget'
import { createClaimService } from '../claims'
import type { Actor, EngineConfig, EngineContext } from '../contracts'
import { createDatabase } from '../db'
import { createDefinitionService } from '../definitions'
import { createTemporaryDatabase } from '../db/__fixtures__/temporary-database'
import { createDispatcher } from '../dispatcher'
import { createMachineService } from '../machines'
import { execProcess, type Exec } from '../runner/orca/orca-cli'
import { createOrcaRunnerWith } from '../runner/orca/orca-runner'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createWorkflowService } from '../workflows'
import { createRecovery } from '.'

const adminDsn = process.env.QUIBO_ENGINE_TEST_DSN

/** A sandbox repo, a fake Orca host and two engines sharing one database: before and after. */
async function sandbox() {
  const database = await createTemporaryDatabase()
  const root = await mkdtemp(join(tmpdir(), 'quibo-readopt-'))
  const remote = join(root, 'remote.git')
  const repo = join(root, 'repo')
  const checkout = join(root, 'checkout')
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  git(root, 'init', '--bare', '-b', 'main', remote)
  git(root, 'clone', remote, repo)
  git(repo, 'commit', '--allow-empty', '-m', 'start')
  git(repo, 'push', 'origin', 'HEAD:main')
  git(repo, 'worktree', 'add', '-b', 'work', checkout)

  const agent = { state: 'working' }
  const replies: Record<string, () => unknown> = {
    'repo add': () => ({}),
    'worktree list': () => ({ worktrees: [] }),
    'worktree create': () => ({
      worktree: { id: 'w1', path: checkout, branch: 'refs/heads/work' }
    }),
    'agent launch': () => ({
      outcome: { kind: 'terminal', handle: 'h1', paneKey: 't:l' },
      worktreeId: 'w1'
    }),
    'terminal list': () => ({
      terminals: [{ handle: 'h1', worktreeId: 'w1', connected: true }],
      truncated: false
    }),
    'terminal close': () => ({}),
    'worktree rm': () => ({}),
    'worktree ps': () => ({
      worktrees: [
        {
          worktreeId: 'w1',
          agents: [
            {
              paneKey: 'p',
              address: 'h1',
              state: agent.state,
              prompt: 'x',
              lastAssistantMessage: 'did it'
            }
          ]
        }
      ]
    })
  }
  const exec: Exec = async (program, args, options) =>
    program === 'git'
      ? execProcess(program, args, options)
      : {
          code: 0,
          stdout: JSON.stringify({ ok: true, result: replies[`${args[0]} ${args[1]}`]?.() }),
          stderr: ''
        }

  let now = Date.parse('2030-01-01T00:00:00Z')
  const engine = (): EngineContext => {
    const config: EngineConfig = {
      dsn: database.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'orca',
      options: {
        dispatcher: { machineId: 'host' },
        orcaRunner: { stateDir: join(root, 'state'), pollMs: 5 }
      }
    }
    const context: EngineContext = Object.assign(Object.create(null), {
      config,
      clock: { now: () => new Date(now) }
    })
    context.db = createDatabase(context)
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    context.tickets = createTicketService(context)
    context.claims = createClaimService(context)
    context.machines = createMachineService(context)
    context.workflows = createWorkflowService(context)
    context.definitions = createDefinitionService(context)
    context.approvals = createApprovalService(context)
    context.budget = createBudgetService(context)
    context.runner = createOrcaRunnerWith(context, exec)
    context.dispatcher = createDispatcher(context)
    return context
  }

  const before = engine()
  const after = engine()
  await database.db.migrate()
  await before.db.query("INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')")
  await before.db.query(
    `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('host', 'owner', 'Host', 'computer', true, $1)`,
    [new Date(now).toISOString()]
  )
  await before.db.query("INSERT INTO projects (id, name, repo) VALUES ('p', 'P', $1)", [repo])
  const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
  const host: Actor = { kind: 'engine', memberId: null, machineId: 'host', role: 'owner' }

  const close = async () => {
    await before.db.close()
    await after.db.close()
    await database.drop()
    await rm(root, { recursive: true, force: true })
  }
  const reconcileUntilDone = async (ticketId: string) => {
    now += 3_600_000
    const recovery = createRecovery(after)
    await recovery.reconcile()
    await vi.waitFor(
      async () => expect((await after.tickets.get(owner, ticketId)).status).toBe('done'),
      { timeout: 10_000 }
    )
    await recovery.stop()
    await after.dispatcher.stop()
  }
  return { agent, before, after, owner, host, repo, checkout, git, close, reconcileUntilDone }
}

it.skipIf(!adminDsn)(
  'pushes and closes the work of an agent that outlived an engine restart',
  async () => {
    const { agent, before, owner, host, repo, checkout, git, close, reconcileUntilDone } =
      await sandbox()
    try {
      const ticket = await before.tickets.create(owner, { projectId: 'p', title: 'T' })

      // What a killed engine leaves behind: a claim, a running ticket and a live agent.
      const claim = await before.claims.claim(host, ticket.id, 'host')
      await before.tickets.update(host, ticket.id, ticket.version, { status: 'running' })
      await before.runner.start({
        ticket,
        project: { id: 'p', name: 'P', repo, folder: null },
        step: { name: 'run', needsApproval: false },
        claimNumber: claim!.claimNumber,
        holdsClaim: async () => true
      })
      git(checkout, 'commit', '--allow-empty', '-m', 'agent work')
      agent.state = 'done'

      await reconcileUntilDone(ticket.id)
      expect(git(repo, 'ls-remote', 'origin', 'refs/heads/work').split('\t')[0]).toBe(
        git(checkout, 'rev-parse', 'HEAD')
      )
    } finally {
      await close()
    }
  },
  60_000
)

it.skipIf(!adminDsn)(
  'records a step once when the engine restarts before the next one starts',
  async () => {
    const { agent, before, after, owner, close, reconcileUntilDone } = await sandbox()
    try {
      await before.workflows.save(owner, {
        name: 'two',
        steps: [
          { name: 'first', needsApproval: false },
          { name: 'second', needsApproval: false }
        ],
        runner: { kind: 'any' },
        requiredSecrets: []
      })
      const ticket = await before.tickets.create(owner, {
        projectId: 'p',
        title: 'T',
        workflowName: 'two'
      })
      agent.state = 'done'
      // The first engine dies here: step one is recorded, step two never launches.
      const { start } = before.runner
      let died = false
      before.runner.start = (request) => {
        if (request.step.name !== 'second') {
          return start(request)
        }
        died = true
        return new Promise(() => {})
      }
      await before.dispatcher.launch(owner, ticket.id)
      await vi.waitFor(() => expect(died).toBe(true), { timeout: 10_000 })

      await reconcileUntilDone(ticket.id)
      const count = async (table: 'messages' | 'spend') =>
        (await after.db.query(`SELECT 1 FROM ${table} WHERE ticket_id = $1`, [ticket.id])).length
      expect(await count('messages')).toBe(2)
      expect(await count('spend')).toBe(2)
    } finally {
      await close()
    }
  },
  60_000
)
