// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type * as WindowOwnershipClient from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import { makePersistedUI } from '@/store/slices/ui/ui-slice-test-harness'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import { registerSettingsAndSidebarIpcBridge } from './settings-sidebar-ipc-bridge'

// Why: the pairing bridges subscribe through window.api.mobile, which this test does not exercise.
vi.mock('@/components/settings/mobile/pairing/mobile-qr-auto-generate', () => ({
  registerMobilePairingIpcBridge: () => {}
}))
vi.mock('../../components/mobile/pairing/unpaired-device-auth-notification', () => ({
  subscribeToUnpairedDeviceAuthNotification: () => () => {}
}))
vi.mock('../../components/mobile/pairing/desktop-pairing-notification-subscription', () => ({
  subscribeToDesktopPairingNotifications: () => () => {}
}))
vi.mock('@/lib/workspace/ownership/window-ownership-client', async (importOriginal) => ({
  ...(await importOriginal<typeof WindowOwnershipClient>()),
  isMainWindow: () => true
}))

const originalApi = window.api
const originalUsageOrder = useAppStore.getState().usageOrder

afterEach(() => {
  Reflect.set(window, 'api', originalApi)
  useAppStore.setState({ usageOrder: originalUsageOrder })
})

it('takes a usage order another window saved from the UI state broadcast', () => {
  let onStateChanged: ((ui: PersistedUIState) => void) | undefined
  const subscribe = () => () => {}
  // Why a proxy: the bridge subscribes to many ui events; only the state broadcast matters here.
  // Pending-intent reads stay undefined so the bridge's ?. guards skip them.
  const ui = new Proxy(
    {
      onStateChanged: (listener: (ui: PersistedUIState) => void) => {
        onStateChanged = listener
        return () => {}
      }
    },
    {
      get: (target, key) => {
        if (key in target) {
          return Reflect.get(target, key)
        }
        if (typeof key !== 'string' || key.startsWith('consume')) {
          return undefined
        }
        // Event subscriptions return an unsubscribe; writes such as ui.set resolve and are ignored.
        return key.startsWith('on') ? subscribe : () => Promise.resolve()
      }
    }
  )
  Reflect.set(window, 'api', { ui, settings: { onChanged: subscribe }, mobile: {} })
  useAppStore
    .getState()
    .hydratePersistedUI(makePersistedUI({ usageOrder: 'least-left' }), 'startup')

  const unsubs: (() => void)[] = []
  registerSettingsAndSidebarIpcBridge(unsubs)
  expect(onStateChanged).toBeDefined()

  onStateChanged?.(makePersistedUI({ usageOrder: 'soonest-reset' }))
  expect(useAppStore.getState().usageOrder).toBe('soonest-reset')

  onStateChanged?.(makePersistedUI({ usageOrder: 'fixed' }))
  expect(useAppStore.getState().usageOrder).toBe('fixed')
})
