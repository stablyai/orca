import { expect, it, vi } from 'vitest'
import { ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION } from '../../shared/orchestration/orchestration-runtime-capabilities'
import { buildRuntimeRequestEnvelope } from '../runtime/connection/runtime-request-envelope'
import { RuntimeClientError } from '../runtime/connection/types'
import { AGENT_CONVERSATION_HANDLERS } from './agent-conversations'

const ID = 'orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595'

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
    AGENT_CONVERSATION_HANDLERS['agent send']!({ flags, client, cwd: '/', json: true })
  ).rejects.toThrow(
    "This Orca host doesn't have `orca agent send` yet. Update Orca on build-box. Nothing was sent."
  )
  expect(call).toHaveBeenCalledTimes(1)
  expect(call.mock.calls[0]?.[0]).toBe('agent.send')
})

it('a wait on an older host says nothing about the send', async () => {
  const { call, client } = olderHost()
  const flags = new Map<string, string | boolean>([
    ['request-id', '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e']
  ])

  const refused = AGENT_CONVERSATION_HANDLERS['agent wait']!({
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

it('a retried send carries the replay-only contract; a fresh one carries none', () => {
  expect(
    buildRuntimeRequestEnvelope('agent.send', { orchestrationReplayOnly: true }, 'request', {})
      .orchestrationContractVersion
  ).toBe(ORCHESTRATION_REPLAY_ONLY_CONTRACT_VERSION)
  expect(
    buildRuntimeRequestEnvelope('agent.send', undefined, 'request', {}).orchestrationContractVersion
  ).toBeUndefined()
})
