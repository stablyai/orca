// QA: muting a relayed WSL host tab on the Mac did nothing. Its handle is client-placed (on the
// paired machine), so the mute went to this desktop's own webviews, where no such page exists.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const runtime = vi.hoisted((): { calls: unknown[][] } => ({ calls: [] }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn(async (...args: unknown[]) => {
    runtime.calls.push(args)
    return {}
  })
}))
// The status a relayed WSL host's page reads: the host's own, as the paired machine relays it.
const status = vi.hoisted((): { capabilities: string[] } => ({ capabilities: [] }))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', async () => {
  const { createCompatibleRuntimeStatusResponse } =
    await import('@/runtime/rpc/testing/runtime-compatibility-test-fixture')
  return {
    getRuntimeEnvironmentStatus: vi.fn(async (environmentId: string) => ({
      ...createCompatibleRuntimeStatusResponse(environmentId).result,
      capabilities: status.capabilities
    }))
  }
})

import { useAppStore } from '@/store/index'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { markHydratedBrowserPageHandles } from '../hosts/browser-initialization-presentation-ownership'
import type { RemoteBrowserPageHandle } from '../browser-slice-contract'
import { runtimeCompatibilityChecks } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { withRelayedHostedPageCapabilities } from '../../../../../../shared/browser/runtime/page-hosting-runtime-capabilities'
import { BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY } from '../../../../../../shared/browser/runtime/browser-runtime-capabilities'

// An orcad WSL host has no window or offscreen pages, so it never advertises page controls itself.
const WSL_HOST_CAPABILITIES = ['session.tabs.v1']

const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: '6847da7c-1d2e-4f50-9a61-0c3b5e7d8f90',
  hostEnvironmentId: 'wsl:orca-qa-bots1'
})
const WT = '03866b18-2c4e-4a8b-9f1d-6e5a7b3c2d10::/home/qa/src/projW'
const TAB = 'tab-1'
const PAGE = 'page-1'
const placement = {
  kind: 'client' as const,
  browserHostClientId: 'machine-host',
  browserHostGeneration: 1,
  pageHostGeneration: 1
}
const setPageAudioMuted = vi.fn()

function openPage(handle: RemoteBrowserPageHandle): void {
  useAppStore.setState({
    browserPagesByWorkspace: {
      [TAB]: [
        {
          id: PAGE,
          workspaceId: TAB,
          worktreeId: WT,
          url: 'https://example.com/video',
          title: 'video',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 1
        }
      ]
    },
    remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({ [PAGE]: handle })
  })
}

beforeEach(() => {
  runtimeCompatibilityChecks.clear()
  status.capabilities = withRelayedHostedPageCapabilities(WSL_HOST_CAPABILITIES) ?? []
  runtime.calls = []
  setPageAudioMuted.mockReset()
  vi.stubGlobal('window', { ...globalThis.window, api: { browser: { setPageAudioMuted } } })
})
afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({})
    },
    true
  )
})

it('mutes a relayed WSL host page through the runtime, which the paired machine serves', async () => {
  openPage({ environmentId: RELAYED, remotePageId: 'host-page', placement })
  useAppStore.getState().setBrowserTabAudioMuted(TAB, true)
  await vi.waitFor(() => expect(runtime.calls).toHaveLength(1))
  expect(runtime.calls[0]?.slice(0, 3)).toEqual([
    { kind: 'environment', environmentId: RELAYED },
    'browser.setAudioMuted',
    { worktree: `id:${WT}`, page: 'host-page', muted: true }
  ])
  expect(setPageAudioMuted).not.toHaveBeenCalled()
  expect(useAppStore.getState().browserAudioMutedTabIds[TAB]).toBe(true)
})

it("rolls back a relayed WSL host page's mute when its status doesn't offer one", async () => {
  status.capabilities = WSL_HOST_CAPABILITIES
  expect(status.capabilities).not.toContain(BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY)
  openPage({ environmentId: RELAYED, remotePageId: 'host-page', placement })
  useAppStore.getState().setBrowserTabAudioMuted(TAB, true)
  await vi.waitFor(() =>
    expect(useAppStore.getState().browserAudioMutedTabIds[TAB]).toBeUndefined()
  )
  expect(runtime.calls).toEqual([])
})

it("still mutes a page placed in this desktop's own window locally", async () => {
  openPage({ environmentId: 'paired-server', remotePageId: 'host-page', placement })
  useAppStore.getState().setBrowserTabAudioMuted(TAB, true)
  expect(setPageAudioMuted).toHaveBeenCalledWith({
    browserPageId: PAGE,
    muted: true,
    browserTabId: TAB,
    worktreeId: WT
  })
  await Promise.resolve()
  expect(runtime.calls).toEqual([])
})
