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
  models: ids.map((id, index) => ({ id, label: id, isDefault: index === 0, efforts: [] }))
})
const running = (listed: ReturnType<typeof catalog>) => ({ ...listed, listingInProgress: true })

type Listing = ReturnType<typeof catalog>
type Computer = { saved: Listing; relist: PromiseWithResolvers<Listing> }

/** Each client is one computer connection: its first read, then the list it is still running. */
function mount() {
  const computers = new Map<unknown, Computer>()
  callAgentSession.mockImplementation(
    async (client: unknown, method: string, params: { waitForListing?: boolean }) =>
      method === 'agentSession.createSupport'
        ? { seedOptions: { model: 'model-a' } }
        : params.waitForListing
          ? computers.get(client)!.relist.promise
          : computers.get(client)!.saved
  )
  const seen: { host: HostModelChoices | null } = { host: null }
  const Probe = ({ client }: { client: RpcClient }): null => {
    seen.host = useHostTargetModelChoices(client, true, {
      agent: 'claude',
      worktree: 'id:bot',
      scopeKey: 'bot'
    })
    return null
  }
  let root: ReturnType<typeof create> | undefined
  const connect = async (saved: Listing) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every call on it is mocked above.
    const client = {} as RpcClient
    const relist = Promise.withResolvers<Listing>()
    computers.set(client, { saved, relist })
    await act(async () => {
      const element = createElement(Probe, { client })
      if (root) {
        root.update(element)
      } else {
        root = create(element)
      }
    })
    return (listed: Listing) => act(async () => relist.resolve(listed))
  }
  return { seen, connect }
}

it('has the saved models while the computer lists again, then the new ones', async () => {
  const { seen, connect } = mount()
  const land = await connect(running(catalog('model-a')))
  expect(seen.host).toMatchObject({ catalog: catalog('model-a'), seed: { model: 'model-a' } })

  await land(catalog('model-a', 'model-b'))
  expect(seen.host).toEqual({ catalog: catalog('model-a', 'model-b'), seed: { model: 'model-a' } })
})

it('waits for the new list when the computer has not matched the saved one to its account', async () => {
  const { seen, connect } = mount()
  const old = catalog('old-only')
  const unmatched = { ...old, models: old.models.map((row) => ({ ...row, isDefault: false })) }
  const land = await connect(running(unmatched))
  expect(seen.host).toBeNull()

  await land(catalog('new-only'))
  expect(seen.host).toMatchObject({ catalog: catalog('new-only') })
})

it('never shows one connection the models of another', async () => {
  const { seen, connect } = mount()
  const landFirst = await connect(running(catalog('first-only')))
  expect(seen.host).not.toBeNull()

  const second = { ...catalog('second-only'), models: [] }
  const landSecond = await connect(running(second))
  expect(seen.host).toBeNull()
  await landFirst(catalog('first-only'))
  expect(seen.host).toBeNull()
  await landSecond(catalog('second-only'))
  expect(seen.host).toMatchObject({ catalog: catalog('second-only') })
})
