import { useEffect, useState } from 'react'
import { PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import {
  resolveRemoteFolderScanAvailabilityFromStatus,
  type RemoteFolderScanAvailability
} from './project-member-folder-scan'

export function useRemoteFolderScanAvailability(
  remoteEnvironmentId: string | null
): RemoteFolderScanAvailability {
  const storeAvailability = useAppStoreKeyWhen(
    remoteEnvironmentId !== null,
    'runtimeStatusByEnvironmentId',
    (statuses) =>
      resolveRemoteFolderScanAvailabilityFromStatus(
        statuses.get(remoteEnvironmentId!),
        PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY
      ),
    'offline'
  )
  const [contactGeneration, setContactGeneration] = useState(0)
  const [probeAnswer, setProbeAnswer] = useState<{
    key: string
    state: Exclude<RemoteFolderScanAvailability, 'checking'>
  } | null>(null)
  const needsProbe = remoteEnvironmentId !== null && storeAvailability === 'needs-probe'
  const probeKey = needsProbe ? `${remoteEnvironmentId}\n${contactGeneration}` : null

  useEffect(() => {
    if (!remoteEnvironmentId) {
      return
    }
    return subscribeRuntimeHostContactRegained(remoteEnvironmentId, () =>
      setContactGeneration((generation) => generation + 1)
    )
  }, [remoteEnvironmentId])

  useEffect(() => {
    if (!remoteEnvironmentId || !probeKey) {
      return
    }
    let cancelled = false
    void runtimeEnvironmentSupportsCapability(
      remoteEnvironmentId,
      PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY
    )
      .then((supported) => {
        if (!cancelled) {
          setProbeAnswer({ key: probeKey, state: supported ? 'supported' : 'unsupported' })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProbeAnswer({ key: probeKey, state: 'offline' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [remoteEnvironmentId, probeKey])

  if (storeAvailability !== 'needs-probe') {
    return storeAvailability
  }
  return probeAnswer?.key === probeKey ? probeAnswer.state : 'checking'
}
