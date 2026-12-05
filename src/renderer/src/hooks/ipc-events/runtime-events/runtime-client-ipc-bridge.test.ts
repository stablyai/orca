// @vitest-environment happy-dom
import { act } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerRuntimeClientIpcBridge } from '@/hooks/ipc-events/runtime-events/runtime-client-ipc-bridge'
import { useAppStore } from '@/store'
import { setRuntimeEnvironmentCatalogRefresher } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'

const environment = (id: string): PublicKnownRuntimeEnvironment =>
  ({ id, createdAt: 1, pairingRevision: 1 }) as PublicKnownRuntimeEnvironment

const flush = (): Promise<void> => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

describe('runtime environment catalog changed', () => {
  let catalogListener: (() => void) | null = null
  let listed: PublicKnownRuntimeEnvironment[] = []
  const probe = vi.fn()

  beforeEach(() => {
    catalogListener = null
    listed = [environment('existing')]
    probe.mockReset()
    vi.stubGlobal('api', {
      runtimeEnvironments: {
        list: async () => listed,
        onCatalogChanged: (listener: () => void) => {
          catalogListener = listener
          return () => {
            catalogListener = null
          }
        }
      }
    })
    useAppStore.setState({
      runtimeEnvironments: [...listed],
      runtimeStatusByEnvironmentId: new Map([['existing', { status: null, checkedAt: 1 }]]),
      refreshRuntimeEnvironmentStatus: probe
    } as never)
  })

  afterEach(() => {
    setRuntimeEnvironmentCatalogRefresher(null)
    replaceRuntimeEnvironmentRevisions([])
    useAppStore.setState({
      runtimeEnvironments: [],
      runtimeStatusByEnvironmentId: new Map()
    } as never)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('probes an environment added while the app is open even when it has no connection state yet', async () => {
    const unsubs: (() => void)[] = []
    registerRuntimeClientIpcBridge(unsubs, {
      worktreeChangeRefreshQueue: { request: vi.fn(), stop: vi.fn() },
      activateNotifiedWorktree: vi.fn()
    } as never)

    listed = [environment('existing'), environment('added')]
    catalogListener?.()
    await flush()

    expect(probe.mock.calls.map(([environmentId]) => environmentId)).toEqual(['added'])
    unsubs.forEach((unsubscribe) => unsubscribe())
  })
})
