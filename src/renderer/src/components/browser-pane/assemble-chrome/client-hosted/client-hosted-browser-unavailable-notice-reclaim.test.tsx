// @vitest-environment happy-dom

// A client-hosted pane that mounts before the runtime's first status publication stayed on the
// unavailable screen forever: the mount read missed the status, and nothing else observes a first
// entry (#84573). The first reachable status must trigger one reclaim, without another outage.
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { installBrowserClientHostReclaim } from '@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach'
import { copyBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { ClientHostedBrowserUnavailableNotice } from './client-hosted-browser-unavailable-notice'

const ENVIRONMENT_ID = 'env-first-status'

function stubPlacementProbe(): ReturnType<typeof vi.fn> {
  const prepare = vi.fn(async () => ({ kind: 'client' as const }))
  vi.stubGlobal('api', {
    browser: { readClientHostId: () => 'this-desktop' },
    runtimeEnvironments: { prepareBrowserClientHostPlacement: prepare }
  })
  return prepare
}

function reachableStatus(sequence: number): RuntimeEnvironmentStatus {
  const status = {
    runtimeId: 'rt-1',
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  return {
    status,
    checkedAt: sequence,
    snapshot: {
      environmentId: ENVIRONMENT_ID,
      pairingRevision: 1,
      sequence,
      checkedAt: sequence,
      status,
      verification: 'verified',
      transport: 'ready'
    }
  }
}

function seedRetainedPage(): void {
  useAppStore.setState((state) => {
    const handles = copyBrowserPageHandles(state.remoteBrowserPageHandlesByPageId, ['page-1'])
    handles['page-1'] = {
      environmentId: ENVIRONMENT_ID,
      remotePageId: 'page-1',
      restoredClientHosted: true
    }
    return { remoteBrowserPageHandlesByPageId: handles }
  })
}

function mountNotice(): void {
  render(
    <ClientHostedBrowserUnavailableNotice
      browserPageId="page-1"
      runtimeEnvironmentId={ENVIRONMENT_ID}
      worktreeId="wt-1"
      reopenUrl="https://github.com/"
      placementHostClientId={null}
    />
  )
}

let stopReclaim: (() => void) | null = null

beforeEach(() => {
  // A bare replace of the initial handles object trips the write-invariant; hydration marking is the sanctioned reset.
  markHydratedBrowserPageHandles(useAppStore.getInitialState().remoteBrowserPageHandlesByPageId)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  stopReclaim?.()
  stopReclaim = null
  cleanup()
  vi.unstubAllGlobals()
})

it('reclaims hosting once when the first reachable status arrives after mount', async () => {
  const prepare = stubPlacementProbe()
  stopReclaim = installBrowserClientHostReclaim({
    readState: () => useAppStore.getState(),
    isInContact: () => true
  })
  seedRetainedPage()
  mountNotice()
  expect(prepare).not.toHaveBeenCalled()

  useAppStore.getState().setRuntimeEnvironmentStatus(ENVIRONMENT_ID, reachableStatus(1))
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1))
  expect(prepare.mock.calls[0][0]).toMatchObject({ selector: ENVIRONMENT_ID, preference: 'auto' })
})

it('does not reclaim again when the same status is republished', async () => {
  const prepare = stubPlacementProbe()
  stopReclaim = installBrowserClientHostReclaim({
    readState: () => useAppStore.getState(),
    isInContact: () => true
  })
  seedRetainedPage()
  mountNotice()
  useAppStore.getState().setRuntimeEnvironmentStatus(ENVIRONMENT_ID, reachableStatus(1))
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(1))

  useAppStore.getState().setRuntimeEnvironmentStatus(ENVIRONMENT_ID, reachableStatus(1))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(prepare).toHaveBeenCalledTimes(1)
})
