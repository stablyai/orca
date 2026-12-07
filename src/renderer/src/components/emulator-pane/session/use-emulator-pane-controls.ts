import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { useCallback, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { EmulatorDeviceVisualOrientation } from '../frame/emulator-device-frame-layout'
import type { EmulatorGesturePoint } from '../input/emulator-screen-gesture'

function emulatorRpcScope(worktreeId: string, pane: string | undefined) {
  return pane ? { worktree: worktreeId, pane } : { worktree: worktreeId }
}

export function useEmulatorPaneControls(
  worktreeId: string,
  pane: string | undefined,
  onRotateSettled?: () => void
) {
  const nextRotateOrientationRef = useRef<'landscape_left' | 'portrait'>('landscape_left')
  const visualOrientationEpochRef = useRef(0)
  const [visualOrientation, setVisualOrientation] =
    useState<EmulatorDeviceVisualOrientation>('portrait')

  const sendTap = useCallback(
    async (x: number, y: number) => {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.tap', {
        x,
        y,
        ...emulatorRpcScope(worktreeId, pane)
      })
    },
    [pane, worktreeId]
  )

  const sendButton = useCallback(
    async (name: string) => {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.button', {
        name,
        ...emulatorRpcScope(worktreeId, pane)
      })
    },
    [pane, worktreeId]
  )

  const sendGesture = useCallback(
    async (points: EmulatorGesturePoint[]) => {
      await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.gesture', {
        points,
        ...emulatorRpcScope(worktreeId, pane)
      })
    },
    [pane, worktreeId]
  )

  const sendRotate = useCallback(async () => {
    const orientation = nextRotateOrientationRef.current
    const epoch = visualOrientationEpochRef.current
    await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.rotate', {
      orientation,
      ...emulatorRpcScope(worktreeId, pane)
    })
    if (visualOrientationEpochRef.current !== epoch) {
      return null
    }
    const nextVisualOrientation = orientation === 'landscape_left' ? 'landscape' : 'portrait'
    setVisualOrientation(nextVisualOrientation)
    nextRotateOrientationRef.current =
      orientation === 'landscape_left' ? 'portrait' : 'landscape_left'
    onRotateSettled?.()
    return nextVisualOrientation
  }, [onRotateSettled, pane, worktreeId])

  const resetVisualOrientation = useCallback(() => {
    visualOrientationEpochRef.current += 1
    nextRotateOrientationRef.current = 'landscape_left'
    setVisualOrientation('portrait')
  }, [])

  return { sendTap, sendButton, sendGesture, sendRotate, visualOrientation, resetVisualOrientation }
}
