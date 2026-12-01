import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { COMMAND_SPECS } from '../../specs'
import { parseArgs, validateCommandAndFlags } from '../../arguments/args'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'
import { runtimeRestartedSincePreflightError } from '../../runtime/connection/runtime-restarting-error'
import { ORCHESTRATION_RETRY_IN_RETAINED_SESSION_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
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

type Call = (method: string, params?: unknown, options?: RuntimeCallOptions) => Promise<unknown>

/** A runtime that answers nothing: any call the handler makes is the error. */
const refuseEveryCall: Call = async (method) => {
  called.push(method)
  throw new RuntimeClientError('reached_runtime', 'The runtime was called.')
}

/** worker-start as typed, against `call` (by default a runtime that answers nothing). */
async function workerStart(args: string[], call: Call = refuseEveryCall): Promise<unknown> {
  const argv = ['orchestration', 'worker-start', ...args]
  const parsed = parseArgs(
    argv,
    COMMAND_SPECS.map((spec) => spec.path),
    COMMAND_SPECS
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a runtime the test answers for; the handler reads only these members on these paths.
  const client = { isRemote: false, call } as unknown as RuntimeClient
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

it('sends a --same-session start only to the runtime whose status allowed it', async () => {
  // The runtime that answered the status read restarts, onto an older Orca, before the start.
  let runtime = {
    id: 'rt_1',
    capabilities: [ORCHESTRATION_RETRY_IN_RETAINED_SESSION_RUNTIME_CAPABILITY]
  }
  const startsReached: string[] = []
  const error = await workerStart(
    ['--same-session', ...RETRY],
    async (method, _params, options) => {
      if (method === 'status.get') {
        const answered = runtime
        runtime = { id: 'rt_2', capabilities: [] }
        return { result: { runtimeId: answered.id, capabilities: answered.capabilities } }
      }
      // As the client keeps it: a request pinned to another runtime is refused before it is sent.
      if (options?.preflightRuntimeId && options.preflightRuntimeId !== runtime.id) {
        throw runtimeRestartedSincePreflightError()
      }
      if (method === 'orchestration.workerStart') {
        startsReached.push(runtime.id)
      }
      throw new RuntimeClientError('reached_runtime', 'The runtime was called.')
    }
  )

  expect(error).toMatchObject({ code: 'runtime_unavailable', data: { requestSent: false } })
  // An older Orca would drop --same-session and start a fresh agent; it got no start at all.
  expect(startsReached).toEqual([])
})
