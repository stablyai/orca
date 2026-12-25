// @vitest-environment happy-dom
// A shared agent's host is a row in This computer › Messages from other computers, never a computer
// of this account: no Settings group of its own, and no paired-server read it would refuse.
import { afterEach, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const SHARED: ExecutionHostId = 'runtime:env-shared-ranger'
const PAIRED: ExecutionHostId = 'runtime:g16'

vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', async (original) => ({
  ...(await original<object>()),
  sharedBotHostOf: (hostId: ExecutionHostId) => (hostId === SHARED ? { botName: 'Ranger' } : null)
}))
const callRuntimeRpc = vi.hoisted(() => vi.fn(async () => ({ servers: [] })))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

import { isBotSettingsServer } from '../../settings/bots/bot-settings-computers'
import { requestPairedServerHost } from './use-paired-server-client-mentions'

afterEach(() => callRuntimeRpc.mockClear())

it("gives a paired server its own Settings group, and a shared agent's host none", () => {
  expect(isBotSettingsServer(PAIRED)).toBe(true)
  expect(isBotSettingsServer(SHARED)).toBe(false)
  expect(isBotSettingsServer('local')).toBe(false)
})

it("never asks a shared agent's host for its paired servers, which it refuses a teammate", async () => {
  requestPairedServerHost(SHARED, true)
  requestPairedServerHost(PAIRED, true)

  await vi.waitFor(() => expect(callRuntimeRpc).toHaveBeenCalled())
  const targets = callRuntimeRpc.mock.calls.map((call: unknown[]) => JSON.stringify(call[0]))
  expect(targets.some((target) => target.includes('env-shared-ranger'))).toBe(false)
  expect(targets.some((target) => target.includes('g16'))).toBe(true)
})
