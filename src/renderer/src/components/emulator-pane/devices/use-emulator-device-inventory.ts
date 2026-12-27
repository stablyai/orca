import {
  useCallback,
  useRef,
  useState,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { runWithFinally } from '@/lib/run-with-finally'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { toSimulatorDeviceRows, type RawEmulatorDevice } from './emulator-device-row-mapping'
import { markSimulatorDeviceBooted } from './emulator-device-state'
import {
  emulatorListDevicesErrorText,
  emulatorStartErrorText,
  noEmulatorDevicesError
} from '../session/emulator-pane-error-copy'
import type { SimulatorDeviceRow } from '@/lib/simulator/runtime/emulator-pane-types'

export function useEmulatorDeviceInventory(
  worktreeId: string,
  mountedRef: RefObject<boolean>,
  setError: Dispatch<SetStateAction<string | null>>
) {
  const [devices, setDevices] = useState<SimulatorDeviceRow[]>([])
  const [refreshingDevices, setRefreshingDevices] = useState(false)
  const refreshRequestRef = useRef(0)
  const deviceRefreshErrorRef = useRef<unknown>(null)
  const refreshDevices = useCallback(
    async (bootedTarget?: string | null) => {
      const request = ++refreshRequestRef.current
      setRefreshingDevices(true)
      const isCurrent = () => mountedRef.current && request === refreshRequestRef.current
      return runWithFinally(
        async () => {
          try {
            const raw = await callRuntimeRpc<RawEmulatorDevice[]>(
              emulatorRuntimeTarget(worktreeId),
              'emulator.listDevices',
              {}
            )
            const list = toSimulatorDeviceRows(raw)
            const next = markSimulatorDeviceBooted(list, bootedTarget)
            if (!isCurrent()) {
              return next
            }
            const hadRefreshError = deviceRefreshErrorRef.current !== null
            deviceRefreshErrorRef.current = null
            setDevices(next)
            if (hadRefreshError) {
              setError(null)
            } else if (next.length > 0) {
              const emptyError = emulatorStartErrorText(noEmulatorDevicesError())
              setError((current) => (current === emptyError ? null : current))
            }
            return next
          } catch (error) {
            if (isCurrent()) {
              deviceRefreshErrorRef.current = error
              setDevices([])
              setError(emulatorListDevicesErrorText(error))
            }
            return []
          }
        },
        () => {
          if (isCurrent()) {
            setRefreshingDevices(false)
          }
        }
      )
    },
    [mountedRef, setError, worktreeId]
  )

  const markDeviceBooted = useCallback(
    (rows: SimulatorDeviceRow[], target?: string | null, avdName?: string) => {
      const next = markSimulatorDeviceBooted(rows, target, avdName)
      if (mountedRef.current && next !== rows) {
        setDevices(next)
      }
      return next
    },
    [mountedRef]
  )
  return {
    devices,
    setDevices,
    refreshDevices,
    refreshingDevices,
    deviceRefreshErrorRef,
    markDeviceBooted
  }
}
