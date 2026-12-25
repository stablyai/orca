// An automatic call's compatibility probe is the first request to reach a host, so it carries
// the call's background tag; its machine then never wakes an idle-stopped host for it. A person's
// call probes untagged and is never handed an automatic probe's refusal.
import { afterEach, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { clearRuntimeCompatibilityCache } from '../compatibility/runtime-compatibility-cache'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { callRuntimeRpc } from './runtime-rpc-call'

vi.mock('../../hosts/relayed-wsl-hosts/relayed-wsl-host-catalog', () => ({
  relistRelayedWslHostAfterRefusal: vi.fn(),
  relistRelayedWslHostAfterWake: vi.fn()
}))

const target = {
  kind: 'environment' as const,
  environmentId: toRelayedWslHostEnvironmentId({
    pairedEnvironmentId: 'windows',
    hostEnvironmentId: 'wsl-ubuntu'
  })
}

type Sent = { method: string; background?: boolean }

/** A host asleep on its machine: a tagged read is refused, an untagged one wakes and answers. */
function stubIdleHost(): Sent[] {
  const sent: Sent[] = []
  vi.stubGlobal('navigator', { userActivation: { isActive: false } })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        call: async (request: Sent) => {
          sent.push({ method: request.method, background: request.background })
          return request.background
            ? {
                id: request.method,
                ok: false,
                error: { code: 'remote_runtime_unavailable', message: 'asleep' },
                _meta: { runtimeId: 'windows' }
              }
            : {
                id: request.method,
                ok: true,
                result:
                  request.method === 'status.get'
                    ? { runtimeId: 'wsl-runtime', protocolVersion: RUNTIME_PROTOCOL_VERSION }
                    : {},
                _meta: { runtimeId: 'wsl-runtime' }
              }
        }
      }
    }
  })
  return sent
}

afterEach(() => {
  vi.unstubAllGlobals()
  clearRuntimeCompatibilityCache()
})

it('tags an automatic call’s compatibility probe, so it never wakes an idle host', async () => {
  const sent = stubIdleHost()
  await expect(
    callRuntimeRpc(target, 'repo.list', undefined, { background: true })
  ).rejects.toThrow()
  expect(sent).toEqual([{ method: 'status.get', background: true }])
})

it('tags the probe of a call whose own params say it is a background read', async () => {
  const sent = stubIdleHost()
  await expect(
    callRuntimeRpc<unknown>(target, 'git.status', { admissionTier: 'background' })
  ).rejects.toThrow()
  expect(sent).toEqual([{ method: 'status.get', background: true }])
})

it('probes afresh, untagged, for a person’s call after an automatic probe was refused', async () => {
  const sent = stubIdleHost()
  await expect(
    callRuntimeRpc(target, 'repo.list', undefined, {
      background: true,
      reuseRecentCompatibilityFailure: true
    })
  ).rejects.toThrow()
  await callRuntimeRpc(target, 'repo.list', undefined, { reuseRecentCompatibilityFailure: true })
  expect(sent.slice(1)).toEqual([
    { method: 'status.get', background: undefined },
    { method: 'repo.list', background: undefined }
  ])
})
