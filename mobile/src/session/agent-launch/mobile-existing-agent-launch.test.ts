import { expect, it } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { launchAgentInExistingWorkspace } from './mobile-existing-agent-launch'

it('asks again with the same operation id after a lost reply, so the host starts one agent', async () => {
  // Stands in for the host's launch ledger: one agent per operation id.
  const agents = new Set<unknown>()
  let sends = 0
  const launch = await launchAgentInExistingWorkspace({
    client: {
      ...createFakeRpcClient(),
      sendRequest: async (_method, params) => {
        sends += 1
        agents.add(Object(params).operationId)
        if (sends === 1) {
          throw markRpcDeliveryUnknown(new Error('Connection lost'))
        }
        return {
          id: 'rpc-2',
          ok: true,
          result: {
            outcome: { kind: 'terminal', handle: 'term-1' },
            worktreeId: 'repo-1::/feature',
            receipt: { mode: 'terminal', preferred: 'terminal', reason: 'user_default', detail: '' }
          }
        }
      }
    },
    hostCapabilities: ['agent.launch.v2', 'agent.launch.replay-required.v1'],
    worktreeId: 'repo-1::/feature',
    agent: 'claude'
  })

  expect(launch.kind).toBe('launched')
  expect(sends).toBe(2)
  expect([...agents]).toEqual([expect.any(String)])
})
