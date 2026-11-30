// Consume slot stop files; retain validated instance-bound requests as evidence until exit is proven.
import { watch, type FSWatcher } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  ORCAD_STOP_REQUEST_FILENAME,
  type OrcadManagedStopContext,
  type OrcadManagedStopRequest
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import {
  orcadManagedStopRequestPath,
  validateOrcadManagedStopRequest
} from './orcad-managed-stop-request'
import { claimOrcadManagedStopDecision } from './orcad-managed-stop-decision'
import { withdrawOrcadManagedStopRequest } from './orcad-managed-stop-cancellation'
import { hasErrorCode } from '../../../daemon/endpoint/identity/daemon-process-inspection'
import { watchedDirectoryDeletionCheck } from '../../../../shared/file-watch/windows-deleted-directory-watch'

export type OrcadStopRequestListener = { close(): void }

const DEFAULT_POLL_INTERVAL_MS = 1_000

function listenForRequest<T>(
  requestPath: string,
  consume: (path: string) => T | null | Promise<T | null>,
  onRequest: (request: T) => void,
  pollIntervalMs: number
): OrcadStopRequestListener {
  let closed = false
  let checking = false
  let lastFailure: string | null = null
  const check = async (): Promise<void> => {
    if (closed || checking) {
      return
    }
    checking = true
    let request: T | null
    try {
      request = await consume(requestPath)
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) {
        const failure = error instanceof Error ? error.message : String(error)
        if (failure !== lastFailure) {
          lastFailure = failure
          console.error(`[orcad] refused stop request at ${requestPath}:`, error)
        }
      }
      return
    } finally {
      checking = false
    }
    if (closed || request === null) {
      return
    }
    closed = true
    stop()
    onRequest(request)
  }
  const triggerCheck = (): void => {
    void check()
  }
  const isDirectoryDeleted = watchedDirectoryDeletionCheck(dirname(requestPath))
  let watcher: FSWatcher | null = null
  try {
    watcher = watch(dirname(requestPath), (event, changed) => {
      if (isDirectoryDeleted(event, changed)) {
        // Closing ends libuv's re-arm loop; polling still delivers requests.
        watcher?.close()
        return
      }
      if (!changed || basename(String(changed)) === basename(requestPath)) {
        triggerCheck()
      }
    })
    watcher.on('error', (error) => console.error('[orcad] stop-request watcher failed:', error))
    watcher.unref()
  } catch (error) {
    // Polling still delivers requests when filesystem watching fails.
    console.error('[orcad] stop-request watcher could not start:', error)
  }
  const poll = setInterval(triggerCheck, pollIntervalMs)
  poll.unref()
  const stop = (): void => {
    watcher?.close()
    clearInterval(poll)
  }
  triggerCheck()
  return {
    close: () => {
      closed = true
      stop()
    }
  }
}

export function installOrcadStopRequestListeners(
  onRequest: () => void,
  options: {
    installRoot: string
    managedStop?: OrcadManagedStopContext
    /** Best-effort preparation runs before shutdown and cannot prevent it. */
    beforeManagedStop?: (request: OrcadManagedStopRequest) => Promise<void>
    pollIntervalMs?: number
  }
): OrcadStopRequestListener {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  // Initial checks can close listeners synchronously before setup returns.
  const listeners: OrcadStopRequestListener[] = []
  const close = (): void => {
    for (const listener of listeners) {
      listener.close()
    }
  }
  listeners.push(
    listenForRequest(
      join(options.installRoot, ORCAD_STOP_REQUEST_FILENAME),
      async (path) => {
        await unlink(path)
        return true
      },
      () => onRequest(),
      pollIntervalMs
    )
  )
  const managedStop = options.managedStop
  if (managedStop) {
    const prepare = options.beforeManagedStop ?? (async () => {})
    listeners.push(
      listenForRequest(
        orcadManagedStopRequestPath(managedStop.instance),
        (path) => {
          const request = validateOrcadManagedStopRequest(managedStop, path)
          if (claimOrcadManagedStopDecision(request, 'dispatched') === 'canceled') {
            // Withdraw canceled requests so later transactions can publish their own.
            withdrawOrcadManagedStopRequest(request)
            throw new Error('orcad_managed_stop_canceled')
          }
          return request
        },
        (request) => {
          close()
          void prepare(request)
            .catch((error: unknown) =>
              console.error('[orcad] managed stop preparation failed:', error)
            )
            .finally(onRequest)
        },
        pollIntervalMs
      )
    )
  }
  return { close }
}
