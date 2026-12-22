import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApprovalService } from '../../approvals'
import { createBudgetService } from '../../budget'
import { createClaimService } from '../../claims'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../../contracts'
import { createDatabase } from '../../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../../db/__fixtures__/temporary-database'
import { createDefinitionService } from '../../definitions'
import { createDispatcher } from '../../dispatcher'
import { createMachineService } from '../../machines'
import { createEventStore, createMemberService, createTicketService } from '../../tickets'
import { createWorkflowService } from '../../workflows'
import { execProcess } from './herdr-cli'
import { createHerdrRunnerWith } from './herdr-runner'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

// `pane read` prints plain text and fails for an unknown pane, as herdr 0.9.5 does.
const STUB = `
const fs = require('node:fs')
const path = require('node:path')
const file = (name) => path.join(__dirname, name)
const args = process.argv.slice(2)
const command = args[0] + ' ' + args[1]
const state = JSON.parse(fs.readFileSync(file('herdr.json'), 'utf8'))
const reply = (result) => process.stdout.write(JSON.stringify({ result }))
if (command === 'workspace create') {
  reply({ workspace: { workspace_id: 'w1' }, root_pane: { pane_id: 'w1:p1' } })
} else if (command === 'agent start') {
  fs.writeFileSync(file('name'), args[2])
  reply({})
} else if (command === 'agent list') {
  const name = fs.existsSync(file('name')) && fs.readFileSync(file('name'), 'utf8')
  reply({ agents: name && state.agent ? [{ name, pane_id: 'w1:p1', ...state.agent }] : [] })
} else if (command === 'pane list') {
  reply({ panes: [{ pane_id: 'w1:p1', workspace_id: 'w1' }] })
} else if (command === 'pane read') {
  const wanted = 'pane read w1:p1 --source recent-unwrapped --lines 200 --format text'
  if (args.join(' ') !== wanted) process.exit(1)
  process.stdout.write(state.output)
} else {
  reply({})
}
`

const says = (...content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } })

describe.skipIf(!process.env[TEST_DSN_ENV])('what a stopped Herdr run tells its owner', () => {
  let root: string
  let temp: TemporaryDatabase
  let context: EngineContext
  /** Set to make every `git push` fail with this text, after pushing this commit for real. */
  let failingPush: { commit: string; stderr: string } | null

  const herdr = (agentStatus: string | null, output: string) =>
    writeFile(
      join(root, 'herdr.json'),
      JSON.stringify({
        agent: agentStatus && {
          agent_status: agentStatus,
          agent_session: { agent: 'claude', value: 'session-1' }
        },
        output
      })
    )

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'herdr-stop-report-'))
    failingPush = null
    const folder = join(root, 'folder')
    await mkdir(folder)
    await mkdir(join(root, 'claude', 'projects', 'any'), { recursive: true })
    await writeFile(join(root, 'herdr.cjs'), STUB)
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'))

    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query("INSERT INTO members (id, name, role) VALUES ('owner', 'Owner', 'owner')")
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('host', 'owner', 'Host', 'computer', true, now())`
    )
    await temp.db.query("INSERT INTO projects (id, name, folder) VALUES ('p', 'P', $1)", [folder])

    context = Object.assign(Object.create(null), {
      config: {
        dsn: temp.dsn,
        host: '127.0.0.1',
        port: 0,
        runner: 'herdr',
        options: {
          dispatcher: { machineId: 'host' },
          herdrRunner: {
            stateDir: join(root, 'state'),
            cliPath: 'herdr',
            pollMs: 20,
            permissionGraceMs: 0
          }
        }
      },
      clock: { now: () => new Date('2026-12-21T12:00:00Z') }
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
    // Run through node, so the stub needs no shebang on Windows.
    context.runner = createHerdrRunnerWith(context, async (program, args, cwd) => {
      if (program === 'herdr') {
        return execProcess(process.execPath, [join(root, 'herdr.cjs'), ...args], cwd)
      }
      if (program === 'git' && args[0] === 'push' && failingPush) {
        const { commit, stderr } = failingPush
        const refspec = args[2].replace(/^HEAD:/, `${commit}:`)
        const pushed = await execProcess('git', ['push', args[1], refspec], cwd)
        expect(pushed.code).toBe(0)
        return { code: 1, stdout: '', stderr }
      }
      return execProcess(program, args, cwd)
    })
    context.dispatcher = createDispatcher(context)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await context.dispatcher.stop()
    await context.db.close()
    await temp.drop()
    await rm(root, { recursive: true, force: true })
  })

  const transcript = (...lines: string[]) =>
    writeFile(join(root, 'claude', 'projects', 'any', 'session-1.jsonl'), lines.join('\n'))

  const launch = async (projectId = 'p') => {
    const ticket = await context.tickets.create(owner, { projectId, title: 'T' })
    await context.dispatcher.launch(owner, ticket.id)
    return ticket.id
  }

  const report = async (ticketId: string) => {
    await vi.waitFor(
      async () => expect((await context.tickets.get(owner, ticketId)).status).toBe('needs-owner'),
      { timeout: 15_000 }
    )
    const comments = await context.tickets.comments(owner, ticketId)
    expect(comments).toHaveLength(1)
    return comments[0].body
  }

  it('gives the last message and cleaned output of an agent that exited early', async () => {
    await transcript(says({ type: 'text', text: 'Trying password=hunter2 now' }))
    await herdr('working', '')
    const ticketId = await launch()
    await vi.waitFor(
      async () => {
        const [session] = await context.runner.sessions()
        const file = join(root, 'state', `${encodeURIComponent(session.id)}.json`)
        expect(await readFile(file, 'utf8')).toContain('session-1')
      },
      { timeout: 15_000 }
    )
    await herdr(
      null,
      `\u001b[31mfatal: boom\u001b[0m\nREGION=eu-secret-place\nghp_${'a'.repeat(36)}\n`
    )
    expect(await report(ticketId)).toBe(
      [
        'The run stopped: the agent exited before finishing',
        'Last agent message:\n\nTrying password=[redacted] now',
        'Last output:\n\n    fatal: boom\n    REGION=[redacted]\n    [redacted]'
      ].join('\n\n')
    )
  })

  it('asks for the permission a blocked agent is waiting on', async () => {
    const call = (id: string, command: string) => ({
      type: 'tool_use',
      id,
      name: 'Bash',
      input: { command }
    })
    await transcript(
      says({ type: 'text', text: 'Pushing.' }, call('a', 'git status')),
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: 'a' }] }
      }),
      says(call('b', 'git push'))
    )
    await herdr('blocked', 'Do you want to proceed?\n')
    expect(await report(await launch())).toBe(
      [
        'The agent needs input:\n\nAllow Bash: git push?',
        'Last agent message:\n\nPushing.',
        'Last output:\n\n    Do you want to proceed?'
      ].join('\n\n')
    )
  })

  describe('when git push fails', () => {
    beforeEach(async () => {
      const repo = join(root, 'repo')
      const remote = join(root, 'remote.git')
      const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' })
      git('init', '--bare', '-b', 'main', remote)
      git('init', '-b', 'main', repo)
      const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
      for (const message of ['first', 'second']) {
        git('-C', repo, ...identity, 'commit', '--allow-empty', '-m', message)
      }
      git('-C', repo, 'remote', 'add', 'origin', remote)
      git('-C', repo, 'push', 'origin', 'main')
      await temp.db.query("INSERT INTO projects (id, name, repo) VALUES ('r', 'R', $1)", [repo])
      await transcript(says({ type: 'text', text: 'All built' }))
      await herdr('done', '')
    })

    it('counts the work as delivered when the remote branch already has it', async () => {
      failingPush = { commit: 'HEAD', stderr: 'error: the hook failed' }
      const ticketId = await launch('r')
      await vi.waitFor(
        async () => expect((await context.tickets.get(owner, ticketId)).status).toBe('done'),
        { timeout: 15_000 }
      )
      const comments = await context.tickets.comments(owner, ticketId)
      expect(comments.map((comment) => comment.body)).toEqual(['All built'])
    })

    it('gives the cleaned git error when the remote branch has something else', async () => {
      failingPush = {
        commit: 'HEAD~1',
        stderr: [
          'remote: hint for password=hunter2',
          ' ! [rejected] HEAD -> ticket (non-fast-forward)',
          "error: failed to push some refs to 'https://me:hunter2@example.invalid/app.git'"
        ].join('\n')
      }
      const ticketId = await launch('r')
      expect(await report(ticketId)).toBe(
        [
          'The run stopped: the ticket branch could not be pushed',
          [
            'Error output:\n',
            '    remote: hint for password=[redacted]',
            '     ! [rejected] HEAD -> ticket (non-fast-forward)',
            "    error: failed to push some refs to 'https://[redacted]@example.invalid/app.git'"
          ].join('\n'),
          'Last agent message:\n\nAll built'
        ].join('\n\n')
      )
      expect((await context.tickets.get(owner, ticketId)).reason).toBe(
        'the ticket branch could not be pushed'
      )
    })
  })
})
