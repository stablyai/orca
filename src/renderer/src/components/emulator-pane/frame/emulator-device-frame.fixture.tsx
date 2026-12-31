import { defineFixture } from '../../../component-fixtures/component-fixture'
import { EmulatorDeviceFrame } from './emulator-device-frame'
import type { DeviceFrameStyle } from './emulator-device-frame-layout'

function frameFixture(frameStyle: DeviceFrameStyle, deviceName?: string) {
  return defineFixture({
    width: 360,
    render: () => (
      <div className="flex h-160 flex-col bg-muted p-4">
        <EmulatorDeviceFrame
          worktreeId="fixture-worktree"
          deviceName={deviceName}
          loading={false}
          isLive={false}
          visualOrientation="portrait"
          reportedOrientationRef={{ current: null }}
          uprightStreamSizeRef={{ current: null }}
          keyboardCaptureRef={{ current: null }}
          frameStyle={frameStyle}
          matchDevice
          isActive
          onTap={() => {}}
          onGesture={() => {}}
        />
      </div>
    )
  })
}

export const ios = frameFixture('ios')
export const android = frameFixture('android')
export const none = frameFixture('none')
export const watchUltra = frameFixture('ios', 'Apple Watch Ultra 4 (49mm)')
export const watchSeries = frameFixture('ios', 'Apple Watch Series 12 (46mm)')
