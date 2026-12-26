import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { useCallback, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  EmulatorDeviceVisualOrientation,
  EmulatorStreamOrientation,
  StreamSize
} from '../frame/emulator-device-frame-layout'
import type { EmulatorGesturePoint } from '../input/emulator-screen-gesture'
import {
  isLandscapeOrientation,
  nextEmulatorOrientation,
  startingEmulatorOrientation,
  type EmulatorPlatform,
  type EmulatorRotateDirection
} from './emulator-rotation'

export function useEmulatorPaneControls(
  worktreeId: string,
  /** Named in every call, so a device switched from the CLI meanwhile is not the one acted on. */
  deviceId: string | undefined,
  onRotateSettled?: () => void
) {
  /** The turn last requested here; null until the first one. */
  const orientationRef = useRef<EmulatorStreamOrientation | null>(null)
  const visualOrientationEpochRef = useRef(0)
  const [visualOrientation, setVisualOrientation] =
    useState<EmulatorDeviceVisualOrientation>('portrait')

  const sendTap = useCallback(
    async (x: number, y: number) => {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.tap', {
        x,
        y,
        device: deviceId,
        worktree: worktreeId
      })
    },
    [deviceId, worktreeId]
  )

  const sendButton = useCallback(
    async (name: string) => {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.button', {
        name,
        device: deviceId,
        worktree: worktreeId
      })
    },
    [deviceId, worktreeId]
  )

  const sendGesture = useCallback(
    async (points: EmulatorGesturePoint[]) => {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.gesture', {
        points,
        device: deviceId,
        worktree: worktreeId
      })
    },
    [deviceId, worktreeId]
  )

  const sendRotate = useCallback(
    async (
      platform: EmulatorPlatform,
      /** What the device last reported. */
      reported: EmulatorStreamOrientation | null,
      /** Seeds the first turn only: a resubscribed stream replays frames from before the last one. */
      displaySize: StreamSize | null,
      direction?: EmulatorRotateDirection
    ) => {
      const orientation = nextEmulatorOrientation(
        reported ?? orientationRef.current ?? startingEmulatorOrientation(displaySize),
        platform,
        direction
      )
      const epoch = visualOrientationEpochRef.current
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.rotate', {
        orientation,
        device: deviceId,
        worktree: worktreeId
      })
      if (visualOrientationEpochRef.current !== epoch) {
        return null
      }
      const nextVisualOrientation = isLandscapeOrientation(orientation) ? 'landscape' : 'portrait'
      setVisualOrientation(nextVisualOrientation)
      orientationRef.current = orientation
      onRotateSettled?.()
      return nextVisualOrientation
    },
    [deviceId, onRotateSettled, worktreeId]
  )

  /** Returns an undo for a device switch the host refuses. */
  const resetVisualOrientation = useCallback(() => {
    const previous = orientationRef.current
    visualOrientationEpochRef.current += 1
    orientationRef.current = null
    setVisualOrientation('portrait')
    return () => {
      orientationRef.current = previous
      setVisualOrientation(previous && isLandscapeOrientation(previous) ? 'landscape' : 'portrait')
    }
  }, [])

  return { sendTap, sendButton, sendGesture, sendRotate, visualOrientation, resetVisualOrientation }
}
