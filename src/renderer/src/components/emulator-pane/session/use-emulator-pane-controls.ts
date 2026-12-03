import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { useCallback, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { EmulatorDeviceVisualOrientation } from '../frame/emulator-device-frame-layout'
import type { EmulatorGesturePoint } from '../input/emulator-screen-gesture'

export function useEmulatorPaneControls(worktreeId: string, onRotateSettled?: () => void) {
  const nextRotateOrientationRef = useRef<'landscape_left' | 'portrait'>('landscape_left')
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

  // Seeds the toggle from the device, so a landscape tablet's first press goes to portrait.
  const syncVisualOrientation = useCallback((orientation: EmulatorDeviceVisualOrientation) => {
    nextRotateOrientationRef.current = orientation === 'landscape' ? 'portrait' : 'landscape_left'
    setVisualOrientation(orientation)
  }, [])

  const sendRotate = useCallback(async () => {
    const orientation = nextRotateOrientationRef.current
    const epoch = visualOrientationEpochRef.current
    await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.rotate', {
      orientation,
      worktree: worktreeId
    })
    if (visualOrientationEpochRef.current !== epoch) {
      return null
    }
    const nextVisualOrientation = orientation === 'landscape_left' ? 'landscape' : 'portrait'
    syncVisualOrientation(nextVisualOrientation)
    onRotateSettled?.()
    return nextVisualOrientation
  }, [onRotateSettled, syncVisualOrientation, worktreeId])

  const resetVisualOrientation = useCallback(() => {
    visualOrientationEpochRef.current += 1
    syncVisualOrientation('portrait')
  }, [syncVisualOrientation])

  return {
    sendTap,
    sendButton,
    sendGesture,
    sendRotate,
    visualOrientation,
    resetVisualOrientation,
    syncVisualOrientation
  }
}
