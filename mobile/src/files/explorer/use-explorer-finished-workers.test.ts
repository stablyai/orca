import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotChatTreeChat, BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useExplorerFinishedWorkers } from './use-explorer-finished-workers'

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function worker(key: string, overrides: Partial<BotChatTreeWorker> = {}): BotChatTreeWorker {
  return { title: key, state: 'done', startedAt: 1, key, ...overrides }
}

function chat(key: string, finished: BotChatTreeWorker[], total: number): BotChatTreeChat {
  return {
    chatId: key,
    title: `Chat ${key}`,
    origin: 'home',
    live: 'idle',
    lastActiveAt: 0,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished,
    finishedTotal: total,
    failedTotal: 0
  }
}

function clientReturning(pages: Record<string, BotChatTreeWorker[]>): RpcClient {
  return {
    sendRequest: vi.fn(async (_method: string, params: unknown) => {
      const ask = params as { chatId: string; finishedAfter?: { key: string } }
      const all = pages[ask.chatId] ?? []
      const start = ask.finishedAfter
        ? all.findIndex((entry) => entry.key === ask.finishedAfter?.key) + 1
        : 0
      return {
        ok: true,
        result: {
          chats: [
            {
              ...chat(ask.chatId, all.slice(start, start + 2), all.length),
              finishedTotal: all.length
            }
          ],
          workspaceChats: {}
        }
      }
    })
  } as unknown as RpcClient
}

type ReadBox = { value: ReadonlyMap<string, readonly BotChatTreeWorker[]> }

function renderHook(
  client: RpcClient | null,
  connState: ConnectionState,
  chats: BotChatTreeChat[]
): ReadBox {
  const box: ReadBox = { value: new Map() }
  act(() => {
    renderer = create(createElement(Probe, { client, connState, chats, box }))
  })
  return box
}

function Probe(props: {
  client: RpcClient | null
  connState: ConnectionState
  chats: BotChatTreeChat[]
  box: ReadBox
}): null {
  const pages = useExplorerFinishedWorkers(props.client, props.connState, 'bot-1', props.chats)
  props.box.value = pages
  return null
}

async function settle(times = 10): Promise<void> {
  for (let round = 0; round < times; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

describe('useExplorerFinishedWorkers', () => {
  it('pages past the shown workers until the chat total is covered', async () => {
    const all = [
      worker('shown-1'),
      worker('shown-2'),
      worker('page2'),
      worker('page3'),
      worker('page4')
    ]
    const chats = [chat('c1', [all[0], all[1]], all.length)]
    const client = clientReturning({ c1: all })
    const read = renderHook(client, 'connected', chats)
    await settle()
    expect(read.value.get('c1')?.map((entry) => entry.key)).toEqual(['page2', 'page3', 'page4'])
    expect((client.sendRequest as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0)
  })

  it('does not page a chat whose shown page already covers the total', async () => {
    const chats = [chat('c1', [worker('only')], 1)]
    const sendRequest = vi.fn()
    const client = { sendRequest } as unknown as RpcClient
    const read = renderHook(client, 'connected', chats)
    await settle()
    expect(read.value.size).toBe(0)
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('stays quiet while the connection is down', async () => {
    const chats = [chat('c1', [worker('shown-1'), worker('shown-2')], 4)]
    const sendRequest = vi.fn()
    const client = { sendRequest } as unknown as RpcClient
    const read = renderHook(client, 'connecting', chats)
    await settle()
    expect(read.value.size).toBe(0)
    expect(sendRequest).not.toHaveBeenCalled()
  })

  it('stops at the page cap instead of looping forever on a lying total', async () => {
    const shown = [worker('shown-1'), worker('shown-2')]
    const chats = [chat('c1', shown, 9999)]
    const endless = new Map<string, BotChatTreeWorker[]>()
    let round = 0
    const client = {
      sendRequest: vi.fn(async (_method: string, params: unknown) => {
        const ask = params as { chatId: string; finishedAfter?: { key: string } }
        const start = ask.finishedAfter
          ? ask.finishedAfter.key === 'shown-2'
            ? 2
            : Number(ask.finishedAfter.key)
          : 2
        round += 1
        endless[`p${round}`] = [worker(`p${round}-a`), worker(`p${round}-b`), worker(`p${round}-c`)]
        void start
        return {
          ok: true,
          result: {
            chats: [
              {
                ...chat(ask.chatId, endless[`p${round}`], 9999),
                finishedTotal: 9999
              }
            ],
            workspaceChats: {}
          }
        }
      })
    } as unknown as RpcClient
    const read = renderHook(client, 'connected', chats)
    await settle(6)
    const got = read.value.get('c1') ?? []
    expect(got.length).toBeGreaterThan(0)
    expect(got.length).toBeLessThanOrEqual(32 * 3)
    expect(round).toBeLessThanOrEqual(32)
  })
})
