import { takeDaemonAdoptionLeaseRelease } from './daemon-endpoint-adoption'
import { trySameProtocolDaemonHandover } from './daemon-live-handover'
import type { DaemonProcessHandle } from './daemon-spawner'

export function createSameProtocolHandoverAttempt(
  params: Parameters<typeof trySameProtocolDaemonHandover>[0] & {
    leaseHandle: (handle: DaemonProcessHandle) => Promise<DaemonProcessHandle>
  }
): () => Promise<DaemonProcessHandle | null> {
  return async () => {
    const handle = await trySameProtocolDaemonHandover(params)
    if (!handle) {
      return null
    }
    const releaseStagingLease = takeDaemonAdoptionLeaseRelease(handle)
    try {
      return await params.leaseHandle(handle)
    } finally {
      releaseStagingLease?.()
    }
  }
}
