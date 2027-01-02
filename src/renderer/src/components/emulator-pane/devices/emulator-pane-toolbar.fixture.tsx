import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { EmulatorPaneToolbar } from './emulator-pane-toolbar'
import { clearRecentEmulatorUrls, rememberEmulatorUrl } from './emulator-recent-urls'
import type { EmulatorPlatform } from '../session/emulator-rotation'
import type { SimulatorDeviceRow } from '@/lib/simulator/runtime/emulator-pane-types'

const DEVICES: Record<EmulatorPlatform, SimulatorDeviceRow> = {
  ios: {
    backend: 'ios',
    name: 'iPhone 17 Pro',
    udid: '0F203250-F945-4DD1-A8C8-8F362FAE83E6',
    runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-0',
    state: 'Booted'
  },
  android: {
    backend: 'android',
    name: 'Pixel_9_Pro',
    udid: 'emulator-5554',
    osVersion: '16',
    state: 'Booted'
  }
}

const STOPPED_IOS: SimulatorDeviceRow = {
  ...DEVICES.ios,
  state: 'Shutdown'
}

type ToolbarFixtureOptions = {
  devices?: SimulatorDeviceRow[]
  selectedUdid?: string | null
  listingDevices?: boolean
}

function toolbarFixture(
  width: number,
  isLive: boolean,
  platform: EmulatorPlatform = 'ios',
  options?: ToolbarFixtureOptions
) {
  const device = DEVICES[platform]
  const devices = options?.devices ?? [device]
  const selectedUdid =
    options && 'selectedUdid' in options ? (options.selectedUdid ?? null) : device.udid
  return defineFixture({
    store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
    width,
    // The pane clips its children, so overflowing controls are cut off at the right edge.
    render: () => (
      <div className="overflow-hidden border border-border bg-background text-sm text-foreground">
        <EmulatorPaneToolbar
          isLive={isLive}
          loading={false}
          listingDevices={options?.listingDevices ?? false}
          devices={devices}
          selectedUdid={selectedUdid}
          serverLabel={null}
          isActive
          onSelectDevice={() => {}}
          onAttach={() => {}}
          onShutdown={() => {}}
          frame="match"
          onFrameChange={() => {}}
          platform={platform}
          isWatch={false}
          keyboard={{
            worktreeId: 'fixture-worktree',
            deviceId: selectedUdid ?? undefined,
            captureRef: { current: null },
            onSendEscape: () => {}
          }}
          actions={{
            busy: false,
            onButton: () => {},
            onRotate: () => {},
            onShake: () => {},
            onRepairInput: platform === 'ios' ? () => {} : undefined,
            onScreenshot: () => {},
            onOpenUrl: () => Promise.resolve('No app on this device can open that link.')
          }}
        />
      </div>
    )
  })
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300))

async function openMenu(frame: HTMLElement): Promise<void> {
  frame
    .querySelector('[aria-label="More actions"]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await settle()
}

export const firstUse = toolbarFixture(420, false, 'ios', {
  devices: [STOPPED_IOS],
  selectedUdid: null
})
export const tinyFirstUse = toolbarFixture(300, false, 'ios', {
  devices: [STOPPED_IOS],
  selectedUdid: null
})
export const runningNoneSelected = toolbarFixture(420, false, 'ios', {
  devices: [DEVICES.ios],
  selectedUdid: null
})
export const selected = toolbarFixture(420, false, 'ios', {
  devices: [STOPPED_IOS],
  selectedUdid: STOPPED_IOS.udid
})
export const listing = toolbarFixture(420, false, 'ios', {
  devices: [],
  selectedUdid: null,
  listingDevices: true
})
export const empty = toolbarFixture(420, false, 'ios', {
  devices: [],
  selectedUdid: null
})
export const tinyDisconnected = toolbarFixture(300, false)
export const tinyConnected = toolbarFixture(300, true)
export const narrowDisconnected = toolbarFixture(420, false)
export const narrowConnected = toolbarFixture(420, true)
export const wideConnected = toolbarFixture(720, true)
export const tinyAndroid = toolbarFixture(300, true, 'android')
export const tinyDisconnectedAndroid = toolbarFixture(300, false, 'android')
export const narrowAndroid = toolbarFixture(420, true, 'android')
export const mediumAndroid = toolbarFixture(480, true, 'android')
export const wideAndroid = toolbarFixture(720, true, 'android')
export const androidMoreActions = defineFixture({ ...narrowAndroid, interact: openMenu })
export const moreActions = defineFixture({ ...narrowConnected, interact: openMenu })
export const openUrl = defineFixture({
  ...narrowConnected,
  setup: () => {
    clearRecentEmulatorUrls()
    rememberEmulatorUrl('https://example.com/products/42')
    rememberEmulatorUrl('myapp://orders/42?tab=items')
  },
  interact: async (frame) => {
    await openMenu(frame)
    for (const item of document.querySelectorAll<HTMLElement>('[role="menuitem"]')) {
      if (item.textContent?.includes('Open URL')) {
        item.click()
      }
    }
    await settle()
  }
})
