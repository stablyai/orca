// A person's Wake is the one call that may wake a host its machine stopped idle.
import { afterEach, expect, it, vi } from 'vitest'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { wakeRelayedWslHost } from './relayed-wsl-host-wake'

const sent = vi.hoisted((): unknown[] => [])
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (...args: unknown[]) => void sent.push(args)
}))
const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

const host: RelayedWslHostView = {
  environmentId: 'relayed-wsl:win:Ubuntu',
  pairedEnvironmentId: 'win',
  pairedName: 'Desk PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready',
  idle: true
}

afterEach(() => {
  sent.length = 0
})

it('sends one person’s call past the rarely-waking status read, shared by repeated clicks', async () => {
  const [first, second] = [wakeRelayedWslHost(host), wakeRelayedWslHost(host)]
  expect(second).toBe(first)
  await expect(first).resolves.toBe(true)
  expect(sent).toEqual([
    [
      { kind: 'environment', environmentId: host.environmentId },
      'ui.get',
      undefined,
      expect.objectContaining({ wake: true, skipCompatibilityCheck: true })
    ]
  ])
  expect(toastError).not.toHaveBeenCalled()
})
