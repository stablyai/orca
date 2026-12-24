import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_RUNTIME_CAPABILITIES,
  AGENT_LAUNCH_ULTRACODE_RUNTIME_CAPABILITY
} from '../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../shared/orchestration/orchestration-runtime-capabilities'
import { parseArgs, validateCommandAndFlags } from '../arguments/args'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { COMMAND_SPECS } from '../specs'

const LAUNCH = 'agent launch --worktree id:repo::wt'
const CREATE = 'worktree create --name task --repo id:repo --no-parent'
const WORKER = 'orchestration worker-start --task task_1 --worktree current --from term_coord'
const CLAUDE = '--agent claude --ultracode --model opus --effort max'

const CURRENT_HOST: string[] = [
  ...AGENT_LAUNCH_RUNTIME_CAPABILITIES,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
]

/** Runs a command line against a host with these capabilities; `starts` collects what it was asked to start. */
async function run(line: string, capabilities: string[], starts: unknown[]): Promise<void> {
  const client = new RuntimeClient('/tmp/ultracode-flag-fixture')
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    if (/^agent\.launch|^worktree\.create$|\.workerStart$/.test(method)) {
      starts.push(params)
    }
    const result = {
      capabilities,
      worktreeId: 'repo::wt',
      outcome: {},
      receipt: {},
      state: 'ready'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the commands read only these reply fields.
    return { id: 'call', ok: true, result, _meta: { runtimeId: 'host' } } as never
  })
  const argv = line.split(' ')
  const parsed = parseArgs(
    argv,
    COMMAND_SPECS.map((spec) => spec.path),
    COMMAND_SPECS
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  await dispatch(parsed.commandPath, { ...parsed, client, cwd: '/tmp', json: true, rawArgs: argv })
}

afterEach(() => vi.restoreAllMocks())

it('sends Ultracode beside the model and effort from every command that starts an agent', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const starts: unknown[] = []
  for (const command of [LAUNCH, CREATE, WORKER]) {
    await run(`${command} ${CLAUDE}`, CURRENT_HOST, starts)
  }
  const sessionOptions = { model: 'opus', effort: 'max', ultracode: 'true' }
  expect(starts).toMatchObject([
    { agent: 'claude', sessionOptions },
    { agent: 'claude', sessionOptions },
    { agent: 'claude', model: 'opus', effort: 'max', ultracode: true }
  ])
})

it('starts nothing where Ultracode would be dropped unseen or cannot apply', async () => {
  const starts: unknown[] = []
  const olderHost = CURRENT_HOST.filter((has) => has !== AGENT_LAUNCH_ULTRACODE_RUNTIME_CAPABILITY)
  for (const command of [LAUNCH, CREATE, WORKER]) {
    await expect(run(`${command} ${CLAUDE}`, olderHost, starts)).rejects.toMatchObject({
      code: 'incompatible_runtime'
    })
    await expect(
      run(`${command} --agent claude --ultracode=false`, CURRENT_HOST, starts)
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  }
  await expect(run(`${CREATE} ${CLAUDE}`, [], starts)).rejects.toMatchObject({
    code: 'incompatible_runtime'
  })
  for (const choices of ['--agent codex', '--agent claude --model claude-haiku-4-5']) {
    for (const command of [LAUNCH, CREATE]) {
      await expect(
        run(`${command} ${choices} --ultracode`, CURRENT_HOST, starts)
      ).rejects.toMatchObject({ code: 'invalid_argument' })
    }
  }
  expect(starts).toEqual([])
})
