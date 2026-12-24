import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { useCallback, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { emulatorErrorText } from '@/lib/simulator/launch/emulator-error-copy'
import type {
  EmulatorDeviceVisualOrientation,
  EmulatorStreamOrientation
} from '../frame/emulator-device-frame-layout'
import type { EmulatorGesturePoint } from '../input/emulator-screen-gesture'

export type DuoHinge = 0 | 130 | 180

export function useEmulatorPaneControls(worktreeId: string, onRotateSettled?: () => void) {
  const deviceEpochRef = useRef(0)
  const [changingPose, setChangingPose] = useState(false)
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

  const changePose = useCallback(
    async (command: { hinge: DuoHinge } | { view?: EmulatorStreamOrientation }) => {
      const epoch = deviceEpochRef.current
      setChangingPose(true)
      try {
        const target = emulatorRuntimeTarget(worktreeId)
        if ('hinge' in command) {
          await callRuntimeRpc(target, 'emulator.exec', {
            command: `fold ${command.hinge}`,
            worktree: worktreeId
          })
          return
        }
        const { view } = command
        const landscape = view
          ? view === 'landscape_left' || view === 'landscape_right'
          : visualOrientation === 'landscape'
        const orientation = landscape ? 'portrait' : 'landscape_left'
        await callRuntimeRpc(target, 'emulator.rotate', { orientation, worktree: worktreeId })
        if (view || deviceEpochRef.current !== epoch) {
          return
        }
        setVisualOrientation(orientation === 'landscape_left' ? 'landscape' : 'portrait')
        onRotateSettled?.()
      } catch (error) {
        if (deviceEpochRef.current === epoch) {
          toast.error(
            emulatorErrorText(
              error,
              translate('emulator.pane.poseFailed', 'Could not change device position.')
            )
          )
        }
      } finally {
        if (deviceEpochRef.current === epoch) {
          setChangingPose(false)
        }
      }
    },
    [onRotateSettled, visualOrientation, worktreeId]
  )

  const sendRotate = (view?: EmulatorStreamOrientation) => changePose({ view })
  const sendFold = (hinge: DuoHinge) => changePose({ hinge })

  const resetVisualOrientation = useCallback(() => {
    deviceEpochRef.current += 1
    setChangingPose(false)
    setVisualOrientation('portrait')
  }, [])

  return {
    sendTap,
    sendButton,
    sendGesture,
    sendRotate,
    sendFold,
    changingPose,
    visualOrientation,
    resetVisualOrientation
  }
}
