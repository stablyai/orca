import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { useCallback, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  EmulatorDeviceVisualOrientation,
  EmulatorStreamOrientation
} from '../frame/emulator-device-frame-layout'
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

  const sendRotate = useCallback(
    async (view?: EmulatorStreamOrientation) => {
      const orientation = view
        ? view === 'landscape_left' || view === 'landscape_right'
          ? 'portrait'
          : 'landscape_left'
        : nextRotateOrientationRef.current
      const epoch = visualOrientationEpochRef.current
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.rotate', {
        orientation,
        worktree: worktreeId
      })
      if (visualOrientationEpochRef.current !== epoch) {
        return null
      }
      nextRotateOrientationRef.current =
        orientation === 'landscape_left' ? 'portrait' : 'landscape_left'
      if (view) {
        return null
      }
      const nextVisualOrientation = orientation === 'landscape_left' ? 'landscape' : 'portrait'
      setVisualOrientation(nextVisualOrientation)
      onRotateSettled?.()
      return nextVisualOrientation
    },
    [onRotateSettled, worktreeId]
  )

  const resetVisualOrientation = useCallback(() => {
    visualOrientationEpochRef.current += 1
    nextRotateOrientationRef.current = 'landscape_left'
    setVisualOrientation('portrait')
  }, [])

  return { sendTap, sendButton, sendGesture, sendRotate, visualOrientation, resetVisualOrientation }
}
