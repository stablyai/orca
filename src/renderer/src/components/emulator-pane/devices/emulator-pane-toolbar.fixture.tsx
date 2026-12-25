import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { EmulatorPaneToolbar } from './emulator-pane-toolbar'
import { clearRecentEmulatorUrls, rememberEmulatorUrl } from './emulator-recent-urls'
import type { EmulatorPlatform } from '../session/emulator-rotation'
import type { SimulatorDeviceRow } from '../session/emulator-pane-types'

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

function toolbarFixture(
  width: number,
  isLive: boolean,
  platform: EmulatorPlatform = 'ios',
  hingeDegrees?: number
) {
  const device =
    hingeDegrees === undefined
      ? DEVICES[platform]
      : {
          ...DEVICES.ios,
          name: 'iPhone Duo',
          runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2'
        }
  return defineFixture({
    store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
    width,
    // The pane clips its children, so overflowing controls are cut off at the right edge.
    render: () => (
      <div className="overflow-hidden border border-border bg-background text-sm text-foreground">
        <EmulatorPaneToolbar
          displayName={device.name}
          isLive={isLive}
          loading={false}
          devices={[device]}
          selectedUdid={device.udid}
          serverLabel={null}
          isActive
          onSelectDevice={() => {}}
          onAttach={() => {}}
          onShutdown={() => {}}
          frame="match"
          onFrameChange={() => {}}
          platform={platform}
          onFold={() => {}}
          hingeDegrees={hingeDegrees}
          keyboard={{
            worktreeId: 'fixture-worktree',
            deviceId: device.udid,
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

export const tinyDisconnected = toolbarFixture(300, false)
export const tinyConnected = toolbarFixture(300, true)
export const narrowDisconnected = toolbarFixture(420, false)
export const narrowConnected = toolbarFixture(420, true)
export const wideConnected = toolbarFixture(720, true)
export const narrowDuo = toolbarFixture(300, true, 'ios', 0)
export const wideDuo = toolbarFixture(720, true, 'ios', 132.6)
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
