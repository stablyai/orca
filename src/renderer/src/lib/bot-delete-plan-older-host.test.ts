// A paired Windows computer on v1.4.329 refuses to pass calls it doesn't know on to its WSL host. Reading
// that as a failure leaves the person unable to delete a bot there.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { readBotDeletePlan } from './bot-catalog'

const bot = {
  id: 'scout',
  hostId: toRuntimeExecutionHostId(
    toRelayedWslHostEnvironmentId({ pairedEnvironmentId: 'windows', hostEnvironmentId: 'ubuntu' })
  )
}

function olderComputerRefuses(error: { code: string; message: string }): void {
  const call = async ({ method }: { method: string }) =>
    method === 'status.get'
      ? createCompatibleRuntimeStatusResponse()
      : { id: method, ok: false, error }
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call } } })
}

beforeEach(() => clearRuntimeCompatibilityCache())
afterEach(() => vi.unstubAllGlobals())

it('falls back to the older delete when the computer before WSL is too old to know the plan', async () => {
  olderComputerRefuses({
    code: 'forbidden',
    message: "Method 'bots.deletePlan' is not served by this computer, so it is not relayed"
  })
  await expect(readBotDeletePlan(bot)).resolves.toBeNull()
})

it.each([
  "Method 'bots.deletePlan' needs 'computer', which is never relayed",
  'Only a directly paired desktop or web client is relayed to a host',
  'Only this computer’s own WSL hosts are relayed to paired clients'
])('keeps a refusal for missing rights: %s', async (message) => {
  olderComputerRefuses({ code: 'forbidden', message })
  await expect(readBotDeletePlan(bot)).rejects.toThrow(message)
})
