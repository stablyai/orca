import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { EmulatorPaneToolbar } from './emulator-pane-toolbar'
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
          canShake
          shaking={false}
          onShake={() => {}}
        />
      </div>
    )
  })
}

export const tinyDisconnected = toolbarFixture(300, false)
export const tinyConnected = toolbarFixture(325, true)
export const narrowDisconnected = toolbarFixture(420, false)
export const narrowConnected = toolbarFixture(420, true)
export const mediumConnected = toolbarFixture(560, true)
export const wideConnected = toolbarFixture(720, true)
export const menuOpen = defineFixture({
  ...wideConnected,
  interact: async (frame) => {
    frame
      .querySelector('[aria-label="More actions"]')
      ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
