import { expect, it, vi } from 'vitest'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { attachMutationRecovery } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../runtime/connection/types'
import { buildRuntimeRequestEnvelope } from '../runtime/connection/runtime-request-envelope'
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

it('asks for a replay only when this or the first send may have reached the host', async () => {
  const requestId = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'
  const outcome = async (sent: boolean, replay = false) => {
    const thrown = attachMutationRecovery(
      new RuntimeClientError('runtime_timeout', 'Timed out.', sent ? {} : { requestSent: false }),
      requestId
    )
    const error = await AGENT_SEND_WAIT_HANDLERS['agent send']!({
      flags: new Map([
        ['id', ID],
        ['text', 'hi'],
        ...(replay ? ([['retry-request', requestId]] as const) : [])
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only call and environmentSelector.
      client: { call: () => Promise.reject(thrown), environmentSelector: 'srv' } as never,
      cwd: '/',
      json: false
    }).catch((failure: unknown) => failure)
    return error === thrown ? 'unchanged' : 'replay advice'
  }

  expect(await outcome(false)).toBe('unchanged')
  expect(await outcome(true)).toBe('replay advice')
  expect(await outcome(false, true)).toBe('replay advice')
})
