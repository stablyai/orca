import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { openDesktopStructuredSession } from './activate-ai-vault-structured-session'
import { terminalEnvironmentId } from './paired-server-open'

const callRuntimeRpc = vi.hoisted(() =>
  vi.fn<(target: RuntimeClientTarget, method: string, params?: unknown) => Promise<unknown>>()
)

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))
vi.mock('../../workspace/activation/worktree-activation', () => ({
  activateAndRevealWorktree: vi.fn()
}))

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.mocked(toast.error).mockReset()
  callRuntimeRpc.mockReset()
})

function setPairedEnvironments(
  environments: { id: string; name: string; peerFingerprint?: string }[]
) {
  useAppStore.setState({
    runtimeEnvironmentCatalogHydrated: true,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: redirect reads id, name, peerFingerprint.
    runtimeEnvironments: environments as unknown as PublicKnownRuntimeEnvironment[]
  })
}

const sender = (address: string) => ({
  kind: 'sender' as const,
  party: { address, terminalHandle: null, orcaSessionId: null },
  messageIds: [] as const,
  displayName: 'Worker'
})

describe('cross-host worker open redirect (#57589)', () => {
  it('redirects 2-host boomerang back to local and 3-host opens to the fingerprint-matched paired server', async () => {
    setPairedEnvironments([
      { id: 'env_b', name: 'Host B', peerFingerprint: 'fp_host_b' },
      { id: 'env_c', name: 'Host C', peerFingerprint: 'fp_host_c' }
    ])
    const hostB: RuntimeClientTarget = { kind: 'environment', environmentId: 'env_b' }

    callRuntimeRpc.mockImplementation(async (target, method) => {
      if (target.kind === 'local' && method === 'status.get') {
        return { runtimeId: 'rt_a', peerFingerprint: 'fp_host_a' }
      }
      if (target.kind === 'environment' && target.environmentId === 'env_b') {
        return { location: null, pairedServer: 'env_a_on_b', pairedServerFingerprint: 'fp_host_a' }
      }
      if (target.kind === 'local') {
        return { location: { kind: 'terminal', handle: 'term_local' } }
      }
      throw new Error(`unexpected rpc ${JSON.stringify(target)} ${method}`)
    })
    const boomerang = await openDesktopStructuredSession(sender('dispatch:ctx_boomerang'), {
      target: hostB
    })
    expect(boomerang).toEqual({ kind: 'terminal', handle: 'term_local', environmentId: null })
    expect(
      boomerang.kind === 'terminal' ? terminalEnvironmentId(hostB, boomerang) : 'wrong'
    ).toBeNull()

    callRuntimeRpc.mockImplementation(async (target, method) => {
      if (target.kind === 'local' && method === 'status.get') {
        return { runtimeId: 'rt_a', peerFingerprint: 'fp_host_a' }
      }
      if (target.kind === 'environment' && target.environmentId === 'env_b') {
        return { location: null, pairedServer: 'env_c_on_b', pairedServerFingerprint: 'fp_host_c' }
      }
      if (target.kind === 'environment' && target.environmentId === 'env_c') {
        return { location: { kind: 'terminal', handle: 'term_c' } }
      }
      throw new Error(`unexpected rpc ${JSON.stringify(target)} ${method}`)
    })
    const threeHost = await openDesktopStructuredSession(sender('dispatch:ctx_three_host'), {
      target: hostB
    })
    expect(threeHost).toEqual({ kind: 'terminal', handle: 'term_c', environmentId: 'env_c' })
    expect(threeHost.kind === 'terminal' ? terminalEnvironmentId(hostB, threeHost) : null).toBe(
      'env_c'
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('enforces single-hop redirects, falls back to local probe when status.get fails, and avoids double-toast with ended feedback', async () => {
    setPairedEnvironments([
      { id: 'env_b', name: 'Host B', peerFingerprint: 'fp_host_b' },
      { id: 'env_c', name: 'Host C', peerFingerprint: 'fp_host_c' }
    ])
    const hostB: RuntimeClientTarget = { kind: 'environment', environmentId: 'env_b' }

    // Single-hop guard: B -> C -> B stops after one redirect.
    callRuntimeRpc.mockImplementation(async (target, method) => {
      if (target.kind === 'local' && method === 'status.get') {
        return { runtimeId: 'rt_a', peerFingerprint: 'fp_host_a' }
      }
      if (target.kind === 'environment' && target.environmentId === 'env_b') {
        return { location: null, pairedServer: 'env_c_on_b', pairedServerFingerprint: 'fp_host_c' }
      }
      return { location: null, pairedServer: 'env_b_on_c', pairedServerFingerprint: 'fp_host_b' }
    })
    const looped = await openDesktopStructuredSession(sender('dispatch:ctx_loop'), {
      target: hostB
    })
    expect(looped).toMatchObject({ kind: 'failed', failure: { reason: 'unknown' } })
    expect(
      callRuntimeRpc.mock.calls.filter(([, m]) => m.startsWith('orchestration.party'))
    ).toHaveLength(2)

    // Unreadable local status falls back to probing local once without double-toasting ended().
    vi.mocked(toast.error).mockReset()
    callRuntimeRpc.mockReset()
    const ended = vi.fn()
    callRuntimeRpc.mockImplementation(async (target, method) => {
      if (target.kind === 'local' && method === 'status.get') {
        throw new Error('local status unavailable')
      }
      if (target.kind === 'environment' && target.environmentId === 'env_b') {
        return { location: null, pairedServer: 'env_x_on_b', pairedServerFingerprint: 'fp_unknown' }
      }
      return { location: null }
    })
    const missed = await openDesktopStructuredSession(sender('dispatch:ctx_unpaired'), {
      target: hostB,
      feedback: {
        unavailable: vi.fn(),
        gone: vi.fn(),
        hostCannotOpen: vi.fn(),
        ended
      }
    })
    expect(missed).toEqual({ kind: 'failed', failure: { reason: 'unknown', beforeEffects: true } })
    expect(ended).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(1)
  })
})
