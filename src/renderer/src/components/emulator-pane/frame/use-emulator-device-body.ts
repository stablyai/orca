import { useCallback, useMemo, type WheelEvent } from 'react'
import {
  digitalCrownDeltaFromWheel,
  type HardwareButtonPhase
} from '#shared/emulator/emulator-hardware-frame'
import type { EmulatorControlStream } from '../streaming/use-emulator-control-stream'
import {
  fitDeviceFrameToPane,
  type DeviceFrameStyle,
  type PaneSize,
  type StreamSize,
  type VisualStreamGeometry
} from './emulator-device-frame-layout'
import { resolveDeviceFrameProfile, type DeviceHardwareControl } from './emulator-device-profiles'

type EmulatorDeviceBodyOptions = Pick<
  EmulatorControlStream,
  'connected' | 'sendDigitalCrown' | 'sendHardwareButton'
> & {
  deviceName: string | undefined
  deviceRuntime: string | undefined
  streamSize: StreamSize | null
  visualStreamGeometry: VisualStreamGeometry
  paneSize: PaneSize | null
  frameStyle: DeviceFrameStyle
  matchDevice: boolean
  canInteract: boolean
}

/** The body drawn around the screen and the input its crown and buttons send. */
export function useEmulatorDeviceBody({
  deviceName,
  deviceRuntime,
  streamSize,
  visualStreamGeometry,
  paneSize,
  frameStyle,
  matchDevice,
  canInteract,
  connected,
  sendDigitalCrown,
  sendHardwareButton
}: EmulatorDeviceBodyOptions) {
  const streamAspectRatio = streamSize ? streamSize.width / streamSize.height : 9 / 19
  const deviceProfile = useMemo(
    () => resolveDeviceFrameProfile(deviceName, deviceRuntime, streamAspectRatio),
    [deviceName, deviceRuntime, streamAspectRatio]
  )
  // An iOS simulator's orientation follows successful rotate requests even if portrait-locked apps keep portrait pixels.
  const screenAspectRatio =
    (!streamSize && deviceProfile.screenAspectRatio) || visualStreamGeometry.aspectRatio
  const bodyAspectRatio = (!streamSize && deviceProfile.screenAspectRatio) || streamAspectRatio
  // Another frame keeps a named phone or tablet body; only a watch's own case gives way to the screen's shape.
  const profile = useMemo(
    () =>
      matchDevice || deviceProfile.kind !== 'watch'
        ? deviceProfile
        : resolveDeviceFrameProfile(undefined, undefined, bodyAspectRatio),
    [bodyAspectRatio, deviceProfile, matchDevice]
  )
  const frameLayout = useMemo(
    () => fitDeviceFrameToPane(paneSize, screenAspectRatio, profile, frameStyle),
    [frameStyle, profile, screenAspectRatio, paneSize]
  )

  const turnCrown = useCallback(
    (event: WheelEvent<HTMLElement>) => {
      const delta = canInteract
        ? digitalCrownDeltaFromWheel(
            event.deltaY,
            event.deltaMode,
            event.currentTarget.clientHeight
          )
        : null
      if (delta !== null) {
        event.preventDefault()
        sendDigitalCrown(delta)
      }
    },
    [canInteract, sendDigitalCrown]
  )

  const pressHardwareControl = useCallback(
    (control: DeviceHardwareControl, phase: HardwareButtonPhase) => {
      sendHardwareButton({ button: control.id, ...control.press, phase })
    },
    [sendHardwareButton]
  )

  return {
    frameLayout,
    screenAspectRatio,
    // The crown stays on the wheel whichever frame is drawn.
    isWatch: deviceProfile.kind === 'watch',
    turnCrown,
    /** Props for the body's clickable crown and buttons. */
    hardwareControls: {
      disabled: !canInteract || !connected,
      onPress: pressHardwareControl,
      onCrownWheel: turnCrown
    }
  }
}
