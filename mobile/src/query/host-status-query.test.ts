import { afterEach, expect, it, vi } from 'vitest'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import {
  seedConnectionHostStatus,
  sendHostStatusRead,
  type HostStatusClient
} from './host-status-query'

afterEach(() => {
  vi.useRealTimers()
})

it('reuses a status only while the connection it was read on is opening', async () => {
  vi.useFakeTimers({ now: 1_000 })
  let connectedAt = 1_000
  let calls = 0
  const client: HostStatusClient = {
    sendRequest: vi.fn(async (): Promise<RpcResponse> => ({
      id: `${++calls}`,
      ok: true,
      result: { runtimeId: `runtime-${calls}` }
    })),
    getState: () => 'connected',
    getGeneration: () => 1,
    getLastConnectedAt: () => connectedAt
  }

  // The shell's seed was read by another world, at a time this one does not know.
  seedConnectionHostStatus(client, { runtimeId: 'seeded' })
  const first = await sendHostStatusRead(client)
  expect(calls).toBe(1)

  vi.advanceTimersByTime(200)
  await expect(sendHostStatusRead(client)).resolves.toBe(first)
  expect(calls).toBe(1)

  // A later mount or tap asks for what the desktop says now.
  vi.advanceTimersByTime(60_000)
  await sendHostStatusRead(client)
  expect(calls).toBe(2)

  // A new connection may be a restarted desktop: nothing read before it stands.
  connectedAt = Date.now()
  vi.advanceTimersByTime(50)
  await sendHostStatusRead(client)
  expect(calls).toBe(3)

  // A phone clock stepped back to just after the connect must not make an old answer stand.
  vi.advanceTimersByTime(60_000)
  vi.setSystemTime(connectedAt + 500)
  await sendHostStatusRead(client)
  expect(calls).toBe(4)
})
