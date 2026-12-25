import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { useCallback, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { EmulatorDeviceVisualOrientation } from '../frame/emulator-device-frame-layout'
import type { ServeSimConfig } from '../streaming/serve-sim-config'
import { createRotationSession } from './emulator-rotation-session'
import type { EmulatorGesturePoint } from '../input/emulator-screen-gesture'
import {
  isLandscapeOrientation,
  type EmulatorPlatform,
  type EmulatorRotateDirection
} from './emulator-rotation'

export function useEmulatorPaneControls(worktreeId: string, onRotateSettled?: () => void) {
  const [initialSession] = useState(createRotationSession)
  const rotation = useRef(initialSession)
  const [config, setConfig] = useState<ServeSimConfig | null>(null)
  const reportConfig = useCallback((report: ServeSimConfig) => {
    setConfig(rotation.current.report(report))
  }, [])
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
      deviceId: string | undefined,
      direction?: EmulatorRotateDirection
    ) => {
      const epoch = visualOrientationEpochRef.current
      const orientation = await rotation.current.rotate(platform, direction, async (target) => {
        if (visualOrientationEpochRef.current !== epoch) {
          return
        }
        await callRuntimeRpc(emulatorRuntimeTarget(worktreeId), 'emulator.rotate', {
          orientation: target,
          device: deviceId,
          worktree: worktreeId
        })
      })
      if (visualOrientationEpochRef.current !== epoch) {
        return null
      }
      setConfig(rotation.current.getDisplayConfig())
      const nextVisualOrientation = isLandscapeOrientation(orientation) ? 'landscape' : 'portrait'
      setVisualOrientation(nextVisualOrientation)
      onRotateSettled?.()
      return nextVisualOrientation
    },
    [onRotateSettled, worktreeId]
  )

  const resetVisualOrientation = useCallback(() => {
    visualOrientationEpochRef.current += 1
    rotation.current = createRotationSession()
    setConfig(null)
    setVisualOrientation('portrait')
  }, [])

  return {
    config,
    reportConfig,
    sendTap,
    sendButton,
    sendGesture,
    sendRotate,
    visualOrientation,
    resetVisualOrientation
  }
}
