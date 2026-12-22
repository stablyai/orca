import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useHostTargetModelChoices, type HostModelChoices } from './use-bot-model-choices'

const { callAgentSession } = vi.hoisted(() => ({ callAgentSession: vi.fn() }))
vi.mock('../session/native-chat/agent-session/mobile-structured-agent-session-rpc', () => ({
  callAgentSession
}))
vi.mock('../worktree/execution-hosts/use-route-capability', () => ({
  useOptionalRouteCapability: () => false
}))

const catalog = (...ids: string[]) => ({
  origin: 'probe',
  fetchedAt: 1,
  models: ids.map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
})

it('has the saved models while the computer lists again, then the new ones', async () => {
  const relist = Promise.withResolvers<ReturnType<typeof catalog>>()
  callAgentSession.mockImplementation(
    async (_client: unknown, method: string, params: { waitForListing?: boolean }) =>
      method === 'agentSession.createSupport'
        ? { seedOptions: { model: 'model-a' } }
        : params.waitForListing
          ? relist.promise
          : { ...catalog('model-a'), listingInProgress: true }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every call on it is mocked above.
  const client = {} as RpcClient
  let host: HostModelChoices | null = null
  const Probe = (): null => {
    host = useHostTargetModelChoices(client, true, {
      agent: 'claude',
      worktree: 'id:bot',
      scopeKey: 'bot'
    })
    return null
  }
  await act(async () => void create(createElement(Probe)))
  expect(host).toMatchObject({ catalog: catalog('model-a'), seed: { model: 'model-a' } })

  await act(async () => relist.resolve(catalog('model-a', 'model-b')))
  expect(host).toEqual({ catalog: catalog('model-a', 'model-b'), seed: { model: 'model-a' } })
})
