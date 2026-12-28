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
import type { SimulatorDeviceRow } from '@/lib/simulator/runtime/emulator-pane-types'

export function useEmulatorDeviceInventory(
  worktreeId: string,
  mountedRef: RefObject<boolean>,
  setError: Dispatch<SetStateAction<string | null>>
) {
  const [devices, setDevices] = useState<SimulatorDeviceRow[]>([])
  const [listing, setListing] = useState(true)
  const pendingListsRef = useRef(0)
  const deviceRefreshErrorRef = useRef<unknown>(null)
  const loadDevices = useCallback(
    async (bootedTarget?: string | null) => {
      try {
        const raw = await callRuntimeRpc<RawEmulatorDevice[]>(
          emulatorRuntimeTarget(worktreeId),
          'emulator.listDevices',
          {}
        )
        const list = toSimulatorDeviceRows(raw)
        const next = markSimulatorDeviceBooted(list, bootedTarget)
        if (!mountedRef.current) {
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
  // Opening the pane lists twice at once; only the last answer ends the loading state.
  const refreshDevices = useCallback(
    (bootedTarget?: string | null) => {
      pendingListsRef.current += 1
      setListing(true)
      return loadDevices(bootedTarget).finally(() => {
        pendingListsRef.current -= 1
        if (pendingListsRef.current === 0) {
          setListing(false)
        }
      })
    },
    [loadDevices]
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
    listingDevices: listing && devices.length === 0,
    setDevices,
    refreshDevices,
    deviceRefreshErrorRef,
    markDeviceBooted
  }
}
