import { androidCommandRoute } from '@/lib/simulator/runtime/paired-android-project'
import { useCallback, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  EmulatorDeviceVisualOrientation,
  EmulatorStreamOrientation
} from '../frame/emulator-device-frame-layout'
import type { EmulatorGesturePoint } from '../input/emulator-screen-gesture'

export function useEmulatorPaneControls(
  worktreeId: string,
  onRotateSettled?: () => void,
  device?: string
) {
  const orientationRef = useRef<EmulatorStreamOrientation>('portrait')
  const visualOrientationEpochRef = useRef(0)
  const [visualOrientation, setVisualOrientation] =
    useState<EmulatorDeviceVisualOrientation>('portrait')

  const sendTap = useCallback(
    async (x: number, y: number) => {
      const route = androidCommandRoute(worktreeId, device)
      await callRuntimeRpc(route.target, 'emulator.tap', {
        x,
        y,
        ...route.params
      })
    },
    [worktreeId, device]
  )

  const sendButton = useCallback(
    async (name: string) => {
      const route = androidCommandRoute(worktreeId, device)
      await callRuntimeRpc(route.target, 'emulator.button', {
        name,
        ...route.params
      })
    },
    [worktreeId, device]
  )

  const sendGesture = useCallback(
    async (points: EmulatorGesturePoint[]) => {
      const route = androidCommandRoute(worktreeId, device)
      await callRuntimeRpc(route.target, 'emulator.gesture', {
        points,
        ...route.params
      })
    },
    [worktreeId, device]
  )

  const sendRotate = useCallback(
    async (/** What the device last reported. */ reported: EmulatorStreamOrientation | null) => {
      const current = reported ?? orientationRef.current
      const orientation = current.startsWith('landscape') ? 'portrait' : 'landscape_left'
      const epoch = visualOrientationEpochRef.current
      const route = androidCommandRoute(worktreeId, device)
      await callRuntimeRpc(route.target, 'emulator.rotate', {
        orientation,
        ...route.params
      })
      if (visualOrientationEpochRef.current !== epoch) {
        return null
      }
      const nextVisualOrientation = orientation === 'landscape_left' ? 'landscape' : 'portrait'
      setVisualOrientation(nextVisualOrientation)
      orientationRef.current = orientation
      onRotateSettled?.()
      return nextVisualOrientation
    },
    [onRotateSettled, worktreeId, device]
  )

  const resetVisualOrientation = useCallback(() => {
    visualOrientationEpochRef.current += 1
    orientationRef.current = 'portrait'
    setVisualOrientation('portrait')
  }, [])

  return { sendTap, sendButton, sendGesture, sendRotate, visualOrientation, resetVisualOrientation }
}
