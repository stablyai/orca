import { useEffect, useMemo, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  cloudVmsAtRisk,
  isCloudVmLost,
  listVmWorkspaces,
  type CloudVmDeleteTarget,
  type VmWorkspaceListing
} from './cloud-vm-loss'

const NOT_ANSWERED: ReadonlyMap<ExecutionHostId, VmWorkspaceListing> = new Map()
const NO_VMS: readonly ExecutionHostId[] = []

/** Hosts of the cloud VMs these deletions take with them, asked anew each time the question opens. */
export function useLostCloudVms(
  targets: readonly CloudVmDeleteTarget[],
  isOpen: boolean
): ReadonlySet<ExecutionHostId> {
  const runtimes = useAppStoreKey('ephemeralVmRuntimesByWorkspaceId')
  const [listings, setListings] = useState(NOT_ANSWERED)
  const atRisk = useMemo(
    () => (isOpen ? cloudVmsAtRisk(runtimes, targets) : NO_VMS),
    [isOpen, runtimes, targets]
  )
  const atRiskKey = atRisk.join('\n')

  useEffect(() => {
    if (!atRiskKey) {
      return
    }
    let current = true
    for (const key of atRiskKey.split('\n')) {
      const hostId = parseExecutionHostId(key)?.id
      if (!hostId) {
        continue
      }
      void listVmWorkspaces(hostId).then((listing) => {
        if (current) {
          setListings((known) => new Map(known).set(hostId, listing))
        }
      })
    }
    return () => {
      current = false
      setListings(NOT_ANSWERED)
    }
  }, [atRiskKey])

  return useMemo(
    () => new Set(atRisk.filter((hostId) => isCloudVmLost(hostId, listings.get(hostId), targets))),
    [atRisk, listings, targets]
  )
}
