import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { useCallback, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  EmulatorDeviceVisualOrientation,
  EmulatorStreamOrientation
} from '../frame/emulator-device-frame-layout'
import type { EmulatorGesturePoint } from '../input/emulator-screen-gesture'
import {
  isLandscapeOrientation,
  nextEmulatorOrientation,
  type EmulatorPlatform,
  type EmulatorRotateDirection
} from './emulator-rotation'

export function useEmulatorPaneControls(worktreeId: string, onRotateSettled?: () => void) {
  const orientationRef = useRef<EmulatorStreamOrientation>('portrait')
  const visualOrientationEpochRef = useRef(0)
  const [visualOrientation, setVisualOrientation] =
    useState<EmulatorDeviceVisualOrientation>('portrait')

  const sendTap = useCallback(
    async (x: number, y: number) => {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.tap', {
        x,
        y,
        worktree: worktreeId
      })
    },
    [worktreeId]
  )

  const sendButton = useCallback(
    async (name: string) => {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.button', {
        name,
        worktree: worktreeId
      })
    },
    [worktreeId]
  )

  const sendGesture = useCallback(
    async (points: EmulatorGesturePoint[]) => {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.gesture', {
        points,
        worktree: worktreeId
      })
    },
    [worktreeId]
  )

  const sendRotate = useCallback(
    async (
      platform: EmulatorPlatform,
      /** What the device last reported. */
      reported: EmulatorStreamOrientation | null,
      direction?: EmulatorRotateDirection
    ) => {
      const orientation = nextEmulatorOrientation(
        reported ?? orientationRef.current,
        platform,
        direction
      )
      const epoch = visualOrientationEpochRef.current
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.rotate', {
        orientation,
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
    [onRotateSettled, worktreeId]
  )

  /** The device's real shape; a matching one keeps the exact quarter turn last requested. */
  const syncVisualOrientation = useCallback((shape: EmulatorDeviceVisualOrientation) => {
    if (isLandscapeOrientation(orientationRef.current) === (shape === 'landscape')) {
      return
    }
    orientationRef.current = shape === 'landscape' ? 'landscape_left' : 'portrait'
    setVisualOrientation(shape)
  }, [])

  /** Returns an undo for a device switch the host refuses. */
  const resetVisualOrientation = useCallback(() => {
    const previous = orientationRef.current
    visualOrientationEpochRef.current += 1
    orientationRef.current = 'portrait'
    setVisualOrientation('portrait')
    return () => {
      orientationRef.current = previous
      setVisualOrientation(isLandscapeOrientation(previous) ? 'landscape' : 'portrait')
    }
  }, [])

  return {
    sendTap,
    sendButton,
    sendGesture,
    sendRotate,
    visualOrientation,
    syncVisualOrientation,
    resetVisualOrientation
  }
}
