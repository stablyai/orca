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

function toolbarFixture(width: number, isLive: boolean, recordingStartedAt: number | null = null) {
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
          captureActivity={null}
          recordingStartedAt={recordingStartedAt}
          recordingEndedAt={null}
          onScreenshot={() => {}}
          onToggleRecording={() => {}}
        />
      </div>
    )
  })
}

export const tinyDisconnected = toolbarFixture(300, false)
export const narrowDisconnected = toolbarFixture(420, false)
export const narrowConnected = toolbarFixture(420, true)
export const wideConnected = toolbarFixture(720, true)
export const narrowRecording = toolbarFixture(420, true, Date.now() - 83_000)
export const wideRecording = toolbarFixture(720, true, Date.now() - 83_000)
