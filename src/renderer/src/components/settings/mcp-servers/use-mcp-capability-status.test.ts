// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const listenersByEnv = new Map<string, Set<() => void>>()
const supportsCapability = vi.fn<(environmentId: string, capability: string) => Promise<boolean>>()
let hostConnected = true
let hostVerification: string | null = 'verified'

vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (environmentId: string, listener: () => void) => {
    let set = listenersByEnv.get(environmentId)
    if (!set) {
      set = new Set()
      listenersByEnv.set(environmentId, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
    }
  }
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: (environmentId: string, capability: string) =>
    supportsCapability(environmentId, capability)
}))

vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusViewSelector: <T>(
    environmentId: string | null,
    selector: (entry: unknown) => T
  ): T => {
    if (!environmentId) {
      return selector(undefined)
    }
    return selector({
      status: hostConnected ? { runtimeId: 'rt-1' } : null,
      snapshot: {
        verification: hostVerification
      }
    })
  }
}))

vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: (entry: { status?: unknown } | undefined) =>
    entry?.status ? 'connected' : 'disconnected'
}))

import { useMcpCapabilityStatus } from './use-mcp-capability-status'

function emitContactRegained(environmentId: string): void {
  for (const listener of listenersByEnv.get(environmentId) ?? []) {
    listener()
  }
}

afterEach(() => {
  listenersByEnv.clear()
  supportsCapability.mockReset()
  hostConnected = true
  hostVerification = 'verified'
})

describe('useMcpCapabilityStatus', () => {
  it('retains supported across same-host reconnect re-probes and transient failures, but updates on unsupported', async () => {
    const initial = deferred<boolean>()
    const reconnectProbe = deferred<boolean>()
    const transientFailure = deferred<boolean>()
    const downgradedProbe = deferred<boolean>()
    supportsCapability
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(reconnectProbe.promise)
      .mockReturnValueOnce(transientFailure.promise)
      .mockReturnValueOnce(downgradedProbe.promise)

    const target: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }
    const { result } = renderHook(() => useMcpCapabilityStatus(target))
    expect(result.current.status).toBe('checking')

    await act(async () => {
      initial.resolve(true)
      await initial.promise
    })
    expect(result.current.status).toBe('supported')

    // Reconnect starts a background re-probe without dropping to checking.
    act(() => {
      emitContactRegained('env-1')
    })
    expect(result.current.status).toBe('supported')

    await act(async () => {
      reconnectProbe.resolve(true)
      await reconnectProbe.promise
    })
    expect(result.current.status).toBe('supported')

    // Transient RPC failure during reconnect does not unmount an already-supported host.
    act(() => {
      emitContactRegained('env-1')
    })
    expect(result.current.status).toBe('supported')

    await act(async () => {
      transientFailure.reject(new Error('transient disconnect'))
      await transientFailure.promise.catch(() => {})
    })
    expect(result.current.status).toBe('supported')

    // Explicit unsupported verdict from a re-enrolled/downgraded host still takes effect.
    act(() => {
      emitContactRegained('env-1')
    })
    expect(result.current.status).toBe('supported')

    await act(async () => {
      downgradedProbe.resolve(false)
      await downgradedProbe.promise
    })
    expect(result.current.status).toBe('unsupported')
  })

  it('shows checking on explicit retry from unreachable and resets when switching hosts', async () => {
    const first = deferred<boolean>()
    const retried = deferred<boolean>()
    const otherHost = deferred<boolean>()
    supportsCapability
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retried.promise)
      .mockReturnValueOnce(otherHost.promise)

    const { result, rerender } = renderHook(
      ({ target }: { target: RuntimeClientTarget }) => useMcpCapabilityStatus(target),
      { initialProps: { target: { kind: 'environment', environmentId: 'env-a' } } }
    )

    await act(async () => {
      first.reject(new Error('offline'))
      await first.promise.catch(() => {})
    })
    expect(result.current.status).toBe('unreachable')

    act(() => {
      result.current.retry()
    })
    expect(result.current.status).toBe('checking')

    await act(async () => {
      retried.resolve(true)
      await retried.promise
    })
    expect(result.current.status).toBe('supported')

    // Switching to another environment must not leak env-a's supported status.
    rerender({ target: { kind: 'environment', environmentId: 'env-b' } })
    expect(result.current.status).toBe('checking')

    await act(async () => {
      otherHost.resolve(true)
      await otherHost.promise
    })
    expect(result.current.status).toBe('supported')
  })
})
