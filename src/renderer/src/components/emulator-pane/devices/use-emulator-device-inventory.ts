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
import { toSimulatorDeviceRows } from './emulator-device-row-mapping'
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
  const latestListRef = useRef<{ request: number; rows?: Promise<SimulatorDeviceRow[]> }>({
    request: 0
  })
  const loadDevices = useCallback(
    (bootedTarget?: string | null) => {
      const latest = latestListRef.current
      const request = ++latest.request
      // Why: lists overlap and can answer out of order, so an older one hands its caller the newest.
      const load = async (): Promise<SimulatorDeviceRow[]> => {
        try {
          const raw = await callRuntimeRpc(
            emulatorRuntimeTarget(worktreeId),
            'emulator.listDevices',
            {}
          )
          const next = markSimulatorDeviceBooted(toSimulatorDeviceRows(raw), bootedTarget)
          if (request !== latest.request) {
            return await (latest.rows ?? Promise.resolve(next))
          }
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
          if (request !== latest.request) {
            return await (latest.rows ?? Promise.resolve([]))
          }
          deviceRefreshErrorRef.current = error
          if (mountedRef.current) {
            setDevices([])
            setError(emulatorListDevicesErrorText(error))
          }
          return []
        }
      }
      latest.rows = load()
      return latest.rows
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
