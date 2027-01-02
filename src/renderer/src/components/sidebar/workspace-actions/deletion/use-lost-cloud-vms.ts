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

type CloudVmAnswers = {
  /** Hosts of the cloud VMs these deletions can take with them. */
  atRisk: readonly ExecutionHostId[]
  /** Those that do go. */
  lost: ReadonlySet<ExecutionHostId>
  /** Until each VM has answered or run out of time, the question says nothing and Delete waits. */
  checking: boolean
}

/** What the cloud VMs say about these deletions, asked anew each time the question opens. */
export function useLostCloudVms(
  targets: readonly CloudVmDeleteTarget[],
  isOpen: boolean,
  {
    owners = targets,
    knownLost
  }: {
    /** The deletions that can take a VM along, when not all can. */
    owners?: readonly CloudVmDeleteTarget[]
    /** VMs asked just before the question opened. */
    knownLost?: ReadonlySet<unknown>
  } = {}
): CloudVmAnswers {
  const vms = useAppStoreKey('destroyableVms')
  const [listings, setListings] = useState(NOT_ANSWERED)
  const atRisk = useMemo(
    () => (isOpen ? cloudVmsAtRisk(vms, owners) : NO_VMS),
    [isOpen, vms, owners]
  )
  const askedKey = atRisk.filter((hostId) => !knownLost?.has(hostId)).join('\n')

  useEffect(() => {
    if (!askedKey) {
      return
    }
    let current = true
    for (const key of askedKey.split('\n')) {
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
  }, [askedKey])

  return useMemo(() => {
    const isKnown = (hostId: ExecutionHostId): boolean => knownLost?.has(hostId) === true
    return {
      atRisk,
      lost: new Set(
        atRisk.filter(
          (hostId) =>
            isKnown(hostId) ||
            (listings.has(hostId) && isCloudVmLost(hostId, listings.get(hostId), targets))
        )
      ),
      checking: atRisk.some((hostId) => !isKnown(hostId) && !listings.has(hostId))
    }
  }, [atRisk, knownLost, listings, targets])
}
