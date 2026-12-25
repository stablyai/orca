import {
  useCallback,
  useRef,
  useState,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { emulatorRuntimeTarget } from '@/lib/simulator/runtime/emulator-runtime-target'
import { toSimulatorDeviceRows, type RawEmulatorDevice } from './emulator-device-row-mapping'
import { markSimulatorDeviceBooted } from './emulator-device-state'
import { emulatorListDevicesErrorText } from '../session/emulator-pane-error-copy'
import type { SimulatorDeviceRow } from '../session/emulator-pane-types'

export function useEmulatorDeviceInventory(
  worktreeId: string,
  mountedRef: RefObject<boolean>,
  setError: Dispatch<SetStateAction<string | null>>
) {
  const [devices, setDevices] = useState<SimulatorDeviceRow[]>([])
  const deviceRefreshErrorRef = useRef<unknown>(null)
  const refreshSeqRef = useRef(0)
  const refreshDevices = useCallback(
    async (bootedTarget?: string | null) => {
      const seq = ++refreshSeqRef.current
      try {
        const raw = await callRuntimeRpc<RawEmulatorDevice[]>(
          emulatorRuntimeTarget(worktreeId),
          'emulator.listDevices',
          {}
        )
        const list = toSimulatorDeviceRows(raw)
        const next = markSimulatorDeviceBooted(list, bootedTarget)
        // A newer refresh already answered; this older list must not undo it.
        if (!mountedRef.current || seq !== refreshSeqRef.current) {
          return next
        }
        const hadRefreshError = deviceRefreshErrorRef.current !== null
        deviceRefreshErrorRef.current = null
        setDevices(next)
        if (hadRefreshError) {
          setError(null)
        }
        return next
      } catch (error) {
        if (seq !== refreshSeqRef.current) {
          return []
        }
        deviceRefreshErrorRef.current = error
        if (mountedRef.current) {
          setDevices([])
          setError(emulatorListDevicesErrorText(error))
        }
        return []
      }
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
  return { devices, setDevices, refreshDevices, deviceRefreshErrorRef, markDeviceBooted }
}
