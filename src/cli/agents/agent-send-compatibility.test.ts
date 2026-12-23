import { expect, it, vi } from 'vitest'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '../../shared/orchestration/orchestration-runtime-capabilities'
import { buildRuntimeRequestEnvelope } from '../runtime/connection/runtime-request-envelope'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { RuntimeClientError } from '../runtime/connection/types'
import { AGENT_SEND_WAIT_HANDLERS } from './agent-send-wait'

const SESSION = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
const ID = `orca_session_id:${SESSION}`

function acceptingHost(environmentSelector: string) {
  const call = vi.fn(async () => ({
    id: 'rpc-1',
    ok: true,
    result: {
      status: 'accepted',
      receipt: {
        v: 1,
        kind: 'chat',
        orcaSessionId: SESSION,
        requestId: '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e',
        delivery: 'admitted_queued',
        chat: {
          sessionId: SESSION,
          operationId: '1-abcd',
          fingerprint: 'fp',
          epoch: 'e1',
          fence: 1
        }
      }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only call and environmentSelector
  return { call, client: { call, environmentSelector } as never }
}

function olderHost() {
  const call = vi.fn(async (_method: string) => {
    throw new RuntimeClientError('method_not_found', 'Unknown method: agent.send')
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only call and environmentSelector
  return { call, client: { call, environmentSelector: 'build-box' } as never }
}

it('an older host is refused by name, with nothing sent and no other route tried', async () => {
  const { call, client } = olderHost()
  const flags = new Map<string, string | boolean>([
    ['id', ID],
    ['text', 'hello']
  ])

  await expect(
    AGENT_SEND_WAIT_HANDLERS['agent send']!({ flags, client, cwd: '/', json: true })
  ).rejects.toThrow(
    "This Orca host doesn't have `orca agent send` yet. Update Orca on build-box. Nothing was sent."
  )
  expect(call).toHaveBeenCalledTimes(1)
  expect(call.mock.calls[0]?.[0]).toBe('agent.send')
})

it.each([
  `structured-agent-session-${SESSION}`,
  `orcaTabId: agent-chat-tab-v1-1\ntabKind: chat\norcaSessionId: ${SESSION}`
])('a copied chat tab id is sent as the session id it names: %j', async (copied) => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const { call, client } = acceptingHost('build-box')

  await AGENT_SEND_WAIT_HANDLERS['agent send']!({
    flags: new Map<string, string | boolean>([
      ['id', copied],
      ['text', 'hello']
    ]),
    client,
    cwd: '/',
    json: true
  })
  expect(call).toHaveBeenCalledWith('agent.send', { id: SESSION, text: 'hello' }, {})
  vi.restoreAllMocks()
})

it('a wait on an older host says nothing about the send', async () => {
  const { call, client } = olderHost()
  const flags = new Map<string, string | boolean>([
    ['request-id', '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e']
  ])

  const refused = AGENT_SEND_WAIT_HANDLERS['agent wait']!({
    flags,
    client,
    cwd: '/',
    json: true
  })

  await expect(refused).rejects.toThrow(
    "This Orca host doesn't have `orca agent wait` yet. Update Orca on build-box."
  )
  await expect(refused).rejects.not.toThrow(/sent/)
  expect(call).toHaveBeenCalledTimes(1)
})

it('a steer on an older host is refused by name, never retried as a send', async () => {
  const { call, client } = olderHost()
  const flags = new Map<string, string | boolean>([
    ['id', ID],
    ['text', 'hello']
  ])

  await expect(
    AGENT_SEND_WAIT_HANDLERS['agent steer']!({ flags, client, cwd: '/', json: true })
  ).rejects.toThrow(
    "This Orca host doesn't have `orca agent steer` yet. Update Orca on build-box. Nothing was sent."
  )
  expect(call.mock.calls.map(([method]) => method)).toEqual(['agent.steer'])
})

it('only a steer names the calling chat, and only to this host', () => {
  const evidence = new OrchestrationRequestEvidence({ ORCA_AGENT_SESSION_ID: SESSION })
  const named = (method: string, remote: boolean) =>
    evidence.envelopeFor(method, { remote, mutation: true, requestId: undefined })
      .orchestrationCompatibilityEvidence
  expect(named('agent.steer', false)).toEqual({ agentSessionId: SESSION })
  expect(named('agent.steer', true)).toBeUndefined()
  expect(named('agent.send', false)).toBeUndefined()
})

it('a retried send carries the replay-only contract; a fresh one carries none', () => {
  expect(
    buildRuntimeRequestEnvelope('agent.send', { orchestrationReplayOnly: true }, 'request', {})
      .orchestrationContractVersion
  ).toBe(ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION)
  expect(
    buildRuntimeRequestEnvelope('agent.send', undefined, 'request', {}).orchestrationContractVersion
  ).toBeUndefined()
})

it('never echoes --pairing-code secrets in follow-up output, while preserving --environment local', async () => {
  const secret = 'pair-secret-token-xyz'
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })
  const { client } = acceptingHost('ambient-remote')

  await AGENT_SEND_WAIT_HANDLERS['agent send']!({
    flags: new Map<string, string | boolean>([
      ['id', ID],
      ['text', 'hi'],
      ['now', true],
      ['pairing-code', secret]
    ]),
    client,
    cwd: '/',
    json: false
  })
  expect(lines.join('\n')).not.toContain(secret)
  expect(lines.join('\n')).toContain('queued to steer its current turn')
  expect(lines.join('\n')).toContain('pass the same --pairing-code')

  lines.length = 0
  await AGENT_SEND_WAIT_HANDLERS['agent send']!({
    flags: new Map<string, string | boolean>([
      ['id', ID],
      ['text', 'hi'],
      ['environment', 'local']
    ]),
    client,
    cwd: '/',
    json: false
  })
  expect(lines.join('\n')).toContain('--environment "local"')
  vi.restoreAllMocks()
})
