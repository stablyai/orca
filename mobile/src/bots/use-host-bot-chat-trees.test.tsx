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
const listeners = vi.hoisted(() => new Set<(event: { type: string }) => void>())

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock('./use-phone-bot-chat-tree', () => ({ botChatTreeRead: { request } }))
vi.mock('../transport/connection/shared-client-events', () => ({
  subscribeSharedClientEvents: (_client: unknown, listener: (event: { type: string }) => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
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
  listeners.clear()
  request.mockReset()
  request.mockImplementation(() => new Promise(() => {}))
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

it('refreshes opened bots on agentListChanged and coalesces notices while a read is in flight', async () => {
  vi.useFakeTimers()
  let resolveFirst!: (value: unknown) => void
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve
      })
  )
  const listings = [listing([{ id: 'a' }, { id: 'b' }])]
  render({ listings, opens: opened('a'), pausedOpen: false })
  expect(readBots()).toEqual(['a'])

  // Advance past the read gap while the first RPC is still pending: repeated notices must coalesce.
  vi.advanceTimersByTime(2_000)
  for (const listener of listeners) {
    listener({ type: 'agentListChanged' })
    listener({ type: 'agentListChanged' })
  }
  expect(readBots()).toEqual(['a'])

  await act(async () => {
    resolveFirst({ ok: false, error: { code: 'ignored', message: 'ignored' } })
    await Promise.resolve()
  })
  expect(readBots()).toEqual(['a', 'a'])
})
