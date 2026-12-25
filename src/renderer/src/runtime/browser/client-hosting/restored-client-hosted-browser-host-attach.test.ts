// @orca-isolated-worker: the reclaim case sets this desktop's host id, which the identity module keeps for the process.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ensureBrowserClientHostOnRuntimeContact,
  ensureBrowserClientHostsForRestoredPages,
  installBrowserClientHostReclaim
} from './restored-client-hosted-browser-host-attach'
import { buildRestoredRemoteBrowserPageHandles } from '@/store/slices/browser/hosts/browser-host-state'
import { toBrowserClientHostPrepareIpcError } from '../../../../../shared/browser/client-hosting/browser-client-host-prepare-error-code'
import { RUNTIME_IDLE_STOPPED_MESSAGE } from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'

function stubPlacementProbe(): ReturnType<typeof vi.fn> {
  const prepare = vi.fn(async () => ({ kind: 'server' as const }))
  vi.stubGlobal('window', {
    api: { runtimeEnvironments: { prepareBrowserClientHostPlacement: prepare } }
  })
  return prepare
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('browser client host recovery', () => {
  it('skips Settings › Browser on contact only for pages this desktop placed, not on a server claim', async () => {
    const prepare = stubPlacementProbe()
    const handles = (placedHere: boolean) => ({
      remoteBrowserPageHandlesByPageId: {
        page: {
          environmentId: 'env-1',
          remotePageId: 'page',
          // A server can name this desktop's host id; that alone proves nothing.
          placement: {
            kind: 'client' as const,
            browserHostClientId: 'this-desktop',
            browserHostGeneration: 1,
            pageHostGeneration: 1
          },
          ...(placedHere ? { placedHere: true as const } : {})
        }
      }
    })
    await ensureBrowserClientHostOnRuntimeContact(handles(false), 'env-1')
    await ensureBrowserClientHostOnRuntimeContact(handles(true), 'env-1')
    expect(prepare.mock.calls.map(([request]) => request.preference)).toEqual(['auto', 'client'])
  })

  it('skips it on relaunch only for saved pages this desktop placed', async () => {
    const prepare = stubPlacementProbe()
    const saved = (remoteBrowserPagePlacedHere: boolean) => ({
      p1: [
        {
          id: 'p1',
          workspaceId: 'w1',
          worktreeId: 'wt',
          url: 'https://example.com/',
          title: '',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 0,
          browserRuntimeEnvironmentId: 'env-2',
          remoteBrowserPageId: remoteBrowserPagePlacedHere ? 'placed-page' : 'claimed-page',
          remoteBrowserPageClientHosted: true,
          remoteBrowserPagePlacedHere
        }
      ]
    })
    await ensureBrowserClientHostsForRestoredPages({
      remoteBrowserPageHandlesByPageId: buildRestoredRemoteBrowserPageHandles(saved(false))
    })
    await ensureBrowserClientHostsForRestoredPages({
      remoteBrowserPageHandlesByPageId: buildRestoredRemoteBrowserPageHandles(saved(true))
    })
    expect(prepare.mock.calls.map(([request]) => request.preference)).toEqual(['auto', 'client'])
  })

  it("never asks to host on contact with a paired machine's WSL host, whose pages that machine hosts", async () => {
    const prepare = stubPlacementProbe()
    const relayed = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'windows-machine',
      hostEnvironmentId: 'wsl:Ubuntu'
    })
    const handles = (environmentId: string) => ({
      remoteBrowserPageHandlesByPageId: {
        page: {
          environmentId,
          remotePageId: 'page',
          placement: {
            kind: 'client' as const,
            browserHostClientId: 'windows-machine-host',
            browserHostGeneration: 1,
            pageHostGeneration: 1
          }
        }
      }
    })
    await ensureBrowserClientHostOnRuntimeContact(handles(relayed), relayed)
    expect(prepare).not.toHaveBeenCalled()
    await ensureBrowserClientHostOnRuntimeContact(handles('env-1'), 'env-1')
    expect(prepare).toHaveBeenCalledTimes(1)
  })
})

// #70299: a host lost while the link stays up has no contact edge, so the reclaim owns the retry and its bounds.
it('reclaims a lost host with backoff, and only while this desktop owes pages to a host in contact', async () => {
  vi.useFakeTimers()
  let dialable = false
  let serverKeepsPages = false
  let inContact = true
  let hostedBy: string | null = null
  let lose = (_event: { environmentId: string }): void => {}
  const prepare = vi.fn(async () => {
    if (!dialable) {
      throw new Error('Could not connect to the remote Orca runtime.')
    }
    return serverKeepsPages
      ? { kind: 'server' as const }
      : { kind: 'client' as const, browserHostClientId: 'this-desktop' }
  })
  vi.stubGlobal('api', { browser: { readClientHostId: () => 'this-desktop' } })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        prepareBrowserClientHostPlacement: prepare,
        onBrowserClientHostLost: (callback: typeof lose) => {
          lose = callback
          return () => {}
        }
      }
    }
  })
  const stop = installBrowserClientHostReclaim({
    readState: () => ({
      remoteBrowserPageHandlesByPageId: hostedBy
        ? {
            page: {
              environmentId: 'env-1',
              remotePageId: 'page',
              placement: {
                kind: 'client' as const,
                browserHostClientId: hostedBy,
                browserHostGeneration: 1,
                pageHostGeneration: 1
              }
            }
          }
        : undefined
    }),
    isInContact: () => inContact
  })
  const lost = (): void => lose({ environmentId: 'env-1' })
  const settled = async (calls: number): Promise<void> => {
    expect(prepare).toHaveBeenCalledTimes(calls)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(prepare).toHaveBeenCalledTimes(calls)
    expect(vi.getTimerCount()).toBe(0)
  }

  // A healthy host's own preparations leave nothing behind to wake up for.
  dialable = true
  await ensureBrowserClientHostOnRuntimeContact(
    {
      remoteBrowserPageHandlesByPageId: {
        page: {
          environmentId: 'env-1',
          remotePageId: 'page',
          placement: {
            kind: 'client' as const,
            browserHostClientId: 'this-desktop',
            browserHostGeneration: 1,
            pageHostGeneration: 1
          }
        }
      }
    },
    'env-1'
  )
  expect(vi.getTimerCount()).toBe(0)
  prepare.mockClear()
  dialable = false

  // No page, then another desktop's page: nothing of ours to recover, so nothing runs.
  lost()
  await settled(0)
  hostedBy = 'other-desktop'
  lost()
  await settled(0)

  // Our page, dials failing: at 0 s, then after 2, 4, 8, 16, 32, 60, 60 and 60 s more.
  hostedBy = 'this-desktop'
  lost()
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(prepare).toHaveBeenCalledTimes(9)

  // The host drops out of contact: the retry ends, and its return is a contact edge.
  inContact = false
  await settled(9)

  // The server keeps the pages (Settings › Browser): an answer, not a failure, so one ask and no wait.
  inContact = true
  dialable = true
  serverKeepsPages = true
  lost()
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(0)
  await settled(10)

  // The desktop may host again: one attempt hosts and the retry ends.
  serverKeepsPages = false
  lost()
  await vi.advanceTimersByTimeAsync(0)
  expect(prepare).toHaveBeenCalledTimes(11)

  // Lost again at once, many times over: it waits out the backoff instead of spinning.
  for (let i = 0; i < 50; i += 1) {
    lost()
  }
  await vi.advanceTimersByTimeAsync(1_000)
  expect(prepare).toHaveBeenCalledTimes(11)
  await vi.advanceTimersByTimeAsync(1_500)
  await settled(12)

  // An idle-stopped WSL host (flattened across IPC to runtime_idle_stopped) must not retry.
  prepare.mockImplementationOnce(async () => {
    const ipc = toBrowserClientHostPrepareIpcError(new Error(RUNTIME_IDLE_STOPPED_MESSAGE))
    throw new Error(
      `Error invoking remote method 'runtimeEnvironments:prepareBrowserClientHostPlacement': Error: ${ipc.message}`
    )
  })
  lost()
  await vi.advanceTimersByTimeAsync(0)
  await settled(13)

  stop()
})
