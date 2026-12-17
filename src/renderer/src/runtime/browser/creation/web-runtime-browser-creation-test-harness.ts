vi.mock('../../web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
  refreshWebRuntimeSessionTabsSnapshot: async (...args: unknown[]) => {
    await H.refreshImpl?.(...args)
  }
}))

vi.mock('./web-runtime-browser-frame-drawn-create', async (importOriginal) => {
  const original = await importOriginal<typeof FrameDrawnCreateModule>()
  return {
    ...original,
    settleFrameDrawnBrowserCreate: async (
      ...args: Parameters<typeof original.settleFrameDrawnBrowserCreate>
    ) => {
      await H.settleHook?.()
      return original.settleFrameDrawnBrowserCreate(...args)
    }
  }
})

// No main exists in these suites: browser-tab opens draw locally per the
// documented fallback, and tab closes run today for the same reason — the
// frame that would answer never arrives. Other layout commands keep the real
// implementation.
vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', async (importOriginal) => {
  const original = await importOriginal<typeof LayoutApplySendModule>()
  return {
    ...original,
    sendLayoutApply: (...args: Parameters<typeof original.sendLayoutApply>) => {
      const [, , command, handlers] = args
      if (command.type === 'openBrowserTab' || command.type === 'closeTabs') {
        handlers.asToday?.()
        return false
      }
      return original.sendLayoutApply(...args)
    }
  }
})

vi.mock('./close-web-runtime-session-tab-lifecycle', () => ({
  destroyWorkspaceWebviews: vi.fn(),
  destroyWebviewsRemovedFromStore: vi.fn(),
  destroyRemovedBrowserWebview: vi.fn(),
  collectBrowserWebviewIds: () => []
}))

// Row helpers for the creation and close-intent suites. Rows live in the
// real app store; the transport lives in test-harness-transport next door.
import { afterEach, beforeEach, vi } from 'vitest'
import { resetClientHostedBrowserCloseReplayForTests } from '../closing/client-hosted-browser-close-intent-replay'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import {
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { resetProviderRuntimeSessionGenerationForTests } from '@/runtime/hosts/observations/provider-runtime-context'
import type * as FrameDrawnCreateModule from './web-runtime-browser-frame-drawn-create'
import type * as LayoutApplySendModule from '@/runtime/workspace-layout/commands/layout-apply-send'

import { bindAppRuntimeStatusStore } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'

import { H } from './web-runtime-browser-creation-test-harness-transport'

// Creation gates poll live statuses, so bind a getState-only adapter (the
// sanctioned RuntimeStatusStore test-double shape), not the whole hook.
bindAppRuntimeStatusStore({
  getState: () => useAppStore.getState(),
  subscribe: () => () => {}
})

/** The live store under test; the row helpers act on it. */
export function storeState(): AppState {
  return useAppStore.getState()
}

beforeEach(() => {
  resetProviderRuntimeSessionGenerationForTests()
  // The replay module keeps per-environment in-flight state outside the
  // store; without a reset an earlier test's drain suppresses a later
  // test's send for the same page.
  resetClientHostedBrowserCloseReplayForTests()
  // Fresh tagged handle map per test; the ownership policy rejects untagged writes.
  useAppStore.setState(
    {
      ...useAppStore.getInitialState(),
      remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({})
    },
    true
  )
  // Pre-pairing default: placement probes stay server-side unless opted into client.
  useAppStore.getState().updateSettings({ browserClientHostedRemoteEnabled: false })
  useAppStore.setState({
    runtimeEnvironments: [publicRuntimeEnvironment({ id: 'env-1', pairingRevision: 1 })]
  })
  clearRuntimeCompatibilityCache('env-1')
  // The creation gate needs the screencast capability from the status map.
  storeState().setRuntimeEnvironmentStatus('env-1', {
    status: {
      runtimeId: 'runtime-1',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: [
        BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
        BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
      ]
    },
    checkedAt: 1
  })
})

afterEach(() => {
  setFrameDrawnServerWorkspaces('env-1', new Set())
})
