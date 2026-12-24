import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { EmulatorPaneToolbar } from './emulator-pane-toolbar'
import { clearRecentEmulatorUrls, rememberEmulatorUrl } from './emulator-recent-urls'
import type { SimulatorDeviceRow } from '../session/emulator-pane-types'

const devices: SimulatorDeviceRow[] = [
  {
    name: 'iPhone 17 Pro',
    udid: '0F203250-F945-4DD1-A8C8-8F362FAE83E6',
    runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-0',
    state: 'Booted'
  }
]

function toolbarFixture(width: number, isLive: boolean) {
  return defineFixture({
    store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
    width,
    // The pane clips its children, so overflowing controls are cut off at the right edge.
    render: () => (
      <div className="overflow-hidden border border-border bg-background text-sm text-foreground">
        <EmulatorPaneToolbar
          displayName="iPhone 17 Pro"
          isLive={isLive}
          loading={false}
          devices={devices}
          selectedUdid={devices[0].udid}
          serverLabel={null}
          onSelectDevice={() => {}}
          onAttach={() => {}}
          onShutdown={() => {}}
          onHome={() => {}}
          onRotate={() => {}}
          actions={{
            busy: false,
            onShake: () => {},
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
