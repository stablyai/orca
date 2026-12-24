import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hostBotFoldKey } from './host-bot-fold-key'
import type { HostBotListing } from './host-bot-listing'
import { useHostBotChatTrees } from './use-host-bot-chat-trees'

// Each chat-tree read is host work, repeated on every foreground, reconnect and notice, so the list
// asks only for the bots this phone lists chats under: the ones opened here.

const request = vi.hoisted(() =>
  vi.fn((_client: unknown, _params: { botId: string }) => new Promise(() => {}))
)
const emitClientEvent = vi.hoisted((): { current: ((event: unknown) => void) | null } => ({
  current: null
}))

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock('../transport/connection/client-context', () => ({
  useRpcClientContext: () => ({ getAllClients: () => [] })
}))
vi.mock('./use-phone-bot-chat-tree', () => ({ botChatTreeRead: { request } }))
vi.mock('../transport/connection/shared-client-events', () => ({
  subscribeSharedClientEvents: (_client: unknown, listener: (event: unknown) => void) => {
    emitClientEvent.current = listener
    return () => {
      if (emitClientEvent.current === listener) {
        emitClientEvent.current = null
      }
    }
  }
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only passed through to the mocked read
const client = {} as RpcClient

function listing(bots: { id: string; paused?: boolean }[]): HostBotListing {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields
  return {
    kind: 'listed',
    hostId: LOCAL_EXECUTION_HOST_ID,
    bots: bots.map(({ id, paused = false }) => ({ id, folderWorkspaceId: `home-${id}`, paused }))
  } as unknown as HostBotListing
}

const opened = (...ids: string[]) =>
  new Set(ids.map((id) => hostBotFoldKey(LOCAL_EXECUTION_HOST_ID, `home-${id}`)))

let renderer: ReactTestRenderer | undefined

function Probe(props: {
  listings: HostBotListing[]
  opens: ReadonlySet<string>
  pausedOpen: boolean
}) {
  useHostBotChatTrees({ client, hostCapabilities: [], ...props })
  return null
}

function render(props: {
  listings: HostBotListing[]
  opens: ReadonlySet<string>
  pausedOpen: boolean
}) {
  act(() => {
    if (renderer) {
      renderer.update(createElement(Probe, props))
    } else {
      renderer = create(createElement(Probe, props))
    }
  })
}

const readBots = () => request.mock.calls.map(([, params]) => params.botId)

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  request.mockClear()
  vi.useRealTimers()
})

it('reads no folded bot, however many are listed', () => {
  const ids = Array.from({ length: 100 }, (_, index) => `bot-${index}`)
  render({ listings: [listing(ids.map((id) => ({ id })))], opens: opened(), pausedOpen: false })
  expect(readBots()).toEqual([])
})

it('reads a bot once it is opened on the phone', () => {
  const listings = [listing([{ id: 'a' }, { id: 'b' }, { id: 'c' }])]
  render({ listings, opens: opened(), pausedOpen: false })
  render({ listings, opens: opened('b'), pausedOpen: false })
  expect(readBots()).toEqual(['b'])
})

it('reads an opened paused bot only while the Paused section is open', () => {
  const listings = [listing([{ id: 'p', paused: true }])]
  render({ listings, opens: opened('p'), pausedOpen: false })
  expect(readBots()).toEqual([])
  render({ listings, opens: opened('p'), pausedOpen: true })
  expect(readBots()).toEqual(['p'])
})

it('falls back to reading every opened bot on an unscoped agentListChanged from an older host', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)
  request.mockImplementation(() =>
    Promise.resolve({ ok: true, result: { chats: [], workspaceChats: {} } })
  )
  const listings = [listing([{ id: 'a' }, { id: 'b' }])]
  render({ listings, opens: opened('a', 'b'), pausedOpen: false })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100)
  })
  request.mockClear()

  await act(async () => {
    emitClientEvent.current?.({ type: 'agentListChanged' })
    await vi.advanceTimersByTimeAsync(1100)
  })
  expect(readBots()).toEqual(['a', 'b'])
})
