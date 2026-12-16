import { afterEach, beforeEach, expect, it } from 'vitest'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../../shared/remote-runtime/cli-agent-caller-capability'
import {
  call,
  clearStructuredHostStub,
  installStructuredHostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  SESSION,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'
import { STRUCTURED_AGENT_SESSION_HOOKS_METHODS } from './structured-agent-session-hooks'

const TRUST = { scope: 'a'.repeat(64), key: 'hook', currentHash: 'hash' }
const REFUSAL = 'Hook trust requires an interactive user client'

beforeEach(installStructuredHostStub)
afterEach(clearStructuredHostStub)

function pairedDesktop(agent: boolean): Parameters<typeof call>[2] {
  const client = {
    ...STRUCTURED_CLIENT,
    pairedDeviceId: 'device-1',
    clientCapabilities: [
      ...STRUCTURED_CLIENT.clientCapabilities,
      ...(agent ? [CLI_AGENT_CALLER_CLIENT_CAPABILITY] : [])
    ]
  }
  return client
}

it('refuses hook trust from an agent using a paired desktop pairing', async () => {
  const reply = await call(
    'agentSession.hooks',
    { sessionId: SESSION, trust: TRUST },
    pairedDesktop(true),
    {},
    STRUCTURED_AGENT_SESSION_HOOKS_METHODS
  )
  expect(reply).toMatchObject({ ok: false, error: { message: REFUSAL } })
})

it('lets the person on a paired desktop past the trust check', async () => {
  const reply = await call(
    'agentSession.hooks',
    { sessionId: SESSION, trust: TRUST },
    pairedDesktop(false),
    {},
    STRUCTURED_AGENT_SESSION_HOOKS_METHODS
  )
  expect(reply).not.toMatchObject({ error: { message: REFUSAL } })
})
