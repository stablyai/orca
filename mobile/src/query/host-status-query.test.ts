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

it('reuses a status only just after it landed on the same connection', async () => {
  vi.useFakeTimers({ now: 50_000 })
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

  vi.setSystemTime(50_050)
  await expect(sendHostStatusRead(client)).resolves.toBe(first)
  expect(calls).toBe(1)

  vi.setSystemTime(110_000)
  const second = await sendHostStatusRead(client)
  expect(second).not.toBe(first)
  expect(calls).toBe(2)

  // A new connection may be a restarted desktop: nothing read before it stands.
  connectedAt = 2_000
  await sendHostStatusRead(client)
  expect(calls).toBe(3)

  // A phone clock stepped back must not make an old answer look new.
  vi.setSystemTime(40_000)
  await sendHostStatusRead(client)
  expect(calls).toBe(4)
})
