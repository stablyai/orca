import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  ORCHESTRATION_CHECK_DISPATCH_RUNTIME_CAPABILITY,
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { dispatch } from '../../dispatch/dispatch'
import { RuntimeClient } from '../../runtime/client'

beforeEach(() => vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, undefined))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function checkNamedDispatch(capabilities: string[]) {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const sent: unknown[] = []
  vi.spyOn(client, 'call').mockImplementation(async (method, params, options) => {
    // The transport picks the params from the status of the connection that sends them.
    const selected = options?.requestSelection
      ? options.requestSelection.paramsForStatus({ capabilities })
      : params
    if (method === 'orchestration.check') {
      sent.push(selected)
    }
    return {
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'rt' },
      result: { messages: [], count: 0 }
    }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = await dispatch(['orchestration', 'check'], {
    flags: new Map([
      ['terminal', 'term_a'],
      ['dispatch', 'ctx_a']
    ]),
    client,
    cwd: '/tmp',
    json: true
  }).then(
    () => null,
    (reason: unknown) => reason
  )
  return { error, sent }
}

// An older runtime drops the name and consumes the mail of whichever mailbox a plain check reads.
it('refuses a named Dispatch before reading when the runtime would ignore the name', async () => {
  const { error, sent } = await checkNamedDispatch([ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY])
  expect(error).toMatchObject({ code: 'invalid_argument' })
  expect(sent).toEqual([])
})

it('sends the named Dispatch to a runtime that reads it', async () => {
  const { error, sent } = await checkNamedDispatch([
    ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
    ORCHESTRATION_CHECK_DISPATCH_RUNTIME_CAPABILITY
  ])
  expect(error).toBeNull()
  expect(sent).toEqual([expect.objectContaining({ dispatch: 'ctx_a' })])
})
