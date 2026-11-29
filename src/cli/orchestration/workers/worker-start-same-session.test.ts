import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { COMMAND_SPECS } from '../../specs'
import { parseArgs, validateCommandAndFlags } from '../../arguments/args'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_LAUNCH_HANDLER } from './worker-launch-handler'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

const RETRY = ['--on', 'server', '--task', 'task_1', '--retry-of', 'ctx_1', '--from', 'term_coord']

/** Every method the handler called, including the optional wake-note read an agent's CLI makes. */
let called: string[] = []

beforeEach(() => {
  called = []
  // As inside an agent's terminal, where the start first reads where a woken turn should reply.
  vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'session_1')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

/** worker-start as typed, against a runtime that answers nothing: any call it makes is the error. */
async function workerStart(args: string[]): Promise<unknown> {
  const argv = ['orchestration', 'worker-start', ...args]
  const parsed = parseArgs(
    argv,
    COMMAND_SPECS.map((spec) => spec.path),
    COMMAND_SPECS
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a runtime that refuses every call; the handler reads only these members before its first call.
  const client = {
    isRemote: false,
    call: async (method: string) => {
      called.push(method)
      throw new RuntimeClientError('reached_runtime', 'The runtime was called.')
    }
  } as unknown as RuntimeClient
  return ORCHESTRATION_WORKER_LAUNCH_HANDLER['orchestration worker-start']({
    flags: parsed.flags,
    client,
    cwd: process.cwd(),
    json: true,
    rawArgs: argv
  }).catch((error: unknown) => error)
}

it.each([
  ['a value on the flag', ['--same-session=false', ...RETRY]],
  ['another agent', ['--same-session', '--agent', 'codex', ...RETRY]],
  ['a model, which would read the runtime first', ['--same-session', '--model', 'm', ...RETRY]],
  ['a new worktree', ['--same-session', '--worktree', 'new-child', ...RETRY]],
  ["this computer's workspace", ['--same-session', '--worktree', 'current', ...RETRY]],
  ['no --on', ['--same-session', '--task', 'task_1', '--retry-of', 'ctx_1']]
])('refuses --same-session with %s before calling the runtime', async (_case, args) => {
  expect(await workerStart(args)).toMatchObject({ code: 'invalid_argument' })
  expect(called).toEqual([])
})

it('asks the runtime only for a valid --same-session retry', async () => {
  expect(await workerStart(['--same-session', ...RETRY])).toMatchObject({
    code: 'reached_runtime'
  })
})
