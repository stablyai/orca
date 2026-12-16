// A call that answers from a host its machine stopped idle woke it. Only a person's call may set the
// host's streams and catalog reads to follow it awake; an automatic one must not keep it up (E9).
import { afterEach, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { provideFocusedHostEnvironmentId } from './runtime-rpc-background-read'
import { callRuntimeRpc } from './runtime-rpc-call'

const relistAfterWake = vi.hoisted(() => vi.fn())
vi.mock('../../hosts/relayed-wsl-hosts/relayed-wsl-host-catalog', () => ({
  relistRelayedWslHostAfterRefusal: vi.fn(),
  relistRelayedWslHostAfterWake: relistAfterWake
}))

const target = {
  kind: 'environment' as const,
  environmentId: toRelayedWslHostEnvironmentId({
    pairedEnvironmentId: 'windows',
    hostEnvironmentId: 'wsl-ubuntu'
  })
}

function stubAnsweringHost(userActing: boolean): void {
  vi.stubGlobal('navigator', { userActivation: { isActive: userActing } })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        call: async (request: { method: string }) => ({
          id: request.method,
          ok: true,
          result: {},
          _meta: { runtimeId: 'wsl-runtime' }
        })
      }
    }
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  provideFocusedHostEnvironmentId(() => null)
  relistAfterWake.mockClear()
})

it('leaves an idle host’s listing alone after an automatic call', async () => {
  stubAnsweringHost(false)
  await callRuntimeRpc(target, 'ui.get', undefined, { skipCompatibilityCheck: true })
  expect(relistAfterWake).not.toHaveBeenCalled()
})

it('reads the listing again after a person’s call, so the host is followed awake', async () => {
  stubAnsweringHost(false)
  await callRuntimeRpc(target, 'ui.get', undefined, { skipCompatibilityCheck: true, wake: true })
  expect(relistAfterWake).toHaveBeenCalledExactlyOnceWith(target.environmentId)

  // A click on this host's own workspace is a person's call too.
  relistAfterWake.mockClear()
  stubAnsweringHost(true)
  provideFocusedHostEnvironmentId(() => target.environmentId)
  await callRuntimeRpc(target, 'repo.list', undefined, { skipCompatibilityCheck: true })
  expect(relistAfterWake).toHaveBeenCalledExactlyOnceWith(target.environmentId)
})
