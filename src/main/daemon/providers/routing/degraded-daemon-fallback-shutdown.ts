import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import {
  clearLocalPtyReplacedByRestart,
  markLocalPtyReplacedByRestart
} from '../../../providers/local-pty/local-pty-provider-state'
import { cancelAndDrainPendingLocalPtySpawns } from '../../../providers/local-pty/local-pty-spawn-state'

export async function shutdownDegradedFallbackSessions<T extends IPtyProvider>(
  sessionProviders: Map<string, T>,
  fallback: T,
  isCanceled: () => boolean
): Promise<number> {
  await cancelAndDrainPendingLocalPtySpawns()
  const processes = await fallback.listProcesses()
  if (isCanceled()) {
    throw new Error('Daemon restart canceled during shutdown')
  }
  const results = await Promise.allSettled(
    processes.map(async ({ id }) => {
      const incarnation =
        fallback instanceof LocalPtyProvider ? markLocalPtyReplacedByRestart(id) : null
      try {
        await fallback.shutdown(id, { immediate: true })
        if (fallback instanceof LocalPtyProvider && fallback.hasPty(id)) {
          throw new Error('Local terminal is still running')
        }
        if (sessionProviders.get(id) === fallback) {
          sessionProviders.delete(id)
        }
      } finally {
        clearLocalPtyReplacedByRestart(id, incarnation)
      }
    })
  )
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : []
  )
  if (failures.length > 0 || (await fallback.listProcesses()).length > 0) {
    throw new AggregateError(
      failures,
      'Could not stop all local fallback terminals before restarting the daemon'
    )
  }
  return results.length
}
