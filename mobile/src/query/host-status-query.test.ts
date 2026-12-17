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

  vi.setSystemTime(1_200)
  await expect(sendHostStatusRead(client)).resolves.toBe(first)
  expect(calls).toBe(1)

  // A later mount or tap asks for what the desktop says now.
  vi.setSystemTime(60_000)
  await sendHostStatusRead(client)
  expect(calls).toBe(2)

  // A new connection may be a restarted desktop: nothing read before it stands.
  connectedAt = 70_000
  vi.setSystemTime(70_050)
  await sendHostStatusRead(client)
  expect(calls).toBe(3)

  // A phone clock stepped back must not make the connection look new for longer.
  vi.setSystemTime(65_000)
  await sendHostStatusRead(client)
  expect(calls).toBe(4)
})
