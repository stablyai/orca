// Regression test for #101911: Home must retry left queued messages with bounded backoff after a transient RPC failure.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import { useLeftQueuedMessages } from './use-left-queued-messages'

const mockSendLeftQueuedMessages = vi.fn()

vi.mock('./home-computer-store', () => ({
  homeComputerStore: () => ({
    available: () => true,
    read: async () => ({ status: 'ok', values: [] }),
    write: async () => ({ written: true })
  })
}))

vi.mock('../session/native-chat/composer/delivery/left-queued-messages', () => ({
  sendLeftQueuedMessages: (...args: unknown[]) => mockSendLeftQueuedMessages(...args)
}))

type Input = Parameters<typeof useLeftQueuedMessages>[0]

let renderer: ReactTestRenderer | null = null

function Harness(props: Input) {
  useLeftQueuedMessages(props)
  return null
}

async function renderHook(input: Input): Promise<void> {
  await act(async () => {
    if (renderer) {
      renderer.update(createElement(Harness, input))
    } else {
      renderer = create(createElement(Harness, input))
    }
  })
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture matching RpcClient methods used here.
const dummyClient = { getState: () => 'connected' } as unknown as RpcClient

function makeProps(connected = true): Input {
  return {
    allClients: [
      { hostId: 'h1', client: dummyClient, state: connected ? 'connected' : 'disconnected' }
    ],
    hostLastConnected: { h1: 1000 },
    worktreeInfo: {
      h1: {
        agents: [{ worktreeId: 'wt1', bot: undefined, executionHost: undefined }]
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal HostWorktreeInfo fixture for chatWorkspaces.
      } as unknown as HostWorktreeInfo
    },
    focused: true
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  mockSendLeftQueuedMessages.mockReset()
})

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

it('retries a failed host with bounded backoff and stops once it succeeds', async () => {
  mockSendLeftQueuedMessages
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)

  await renderHook(makeProps(true))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(mockSendLeftQueuedMessages).toHaveBeenCalledTimes(1)

  // First retry after backoff
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000)
  })
  expect(mockSendLeftQueuedMessages).toHaveBeenCalledTimes(2)

  // Second retry after longer backoff succeeds -> no further retries
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5_000)
  })
  expect(mockSendLeftQueuedMessages).toHaveBeenCalledTimes(3)

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(mockSendLeftQueuedMessages).toHaveBeenCalledTimes(3)
})

it('stops retrying after the bounded attempt cap', async () => {
  mockSendLeftQueuedMessages.mockResolvedValue(true)

  await renderHook(makeProps(true))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  // 1 initial attempt + 3 bounded retries = 4 total
  expect(mockSendLeftQueuedMessages).toHaveBeenCalledTimes(4)
})

it('stops retrying when the host disconnects', async () => {
  mockSendLeftQueuedMessages.mockResolvedValue(true)

  await renderHook(makeProps(true))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  expect(mockSendLeftQueuedMessages).toHaveBeenCalledTimes(1)

  await renderHook(makeProps(false))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(mockSendLeftQueuedMessages).toHaveBeenCalledTimes(1)
})
