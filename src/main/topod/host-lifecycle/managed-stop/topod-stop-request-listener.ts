// Consume slot stop files; retain validated instance-bound requests as evidence until exit is proven.
import { unlinkSync, watch, type FSWatcher } from 'node:fs'
import { access, constants } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  TOPOD_STOP_REQUEST_FILENAME,
  type TopodManagedStopContext,
  type TopodManagedStopRequest
} from '../../../../shared/remote-runtime/topod-lifecycle/topod-stop-request'
import {
  topodManagedStopRequestPath,
  validateTopodManagedStopRequest
} from './topod-managed-stop-request'
import { claimTopodManagedStopDecision } from './topod-managed-stop-decision'
import { cancelTopodManagedStop } from './topod-managed-stop-cancellation'
import {
  holdTopodTerminalAdmissionUntilExit,
  ownsTopodStopAdmissionFence
} from './topod-stop-terminal-admission'
import { hasErrorCode } from '../../../daemon/endpoint/identity/daemon-process-inspection'
import { watchedDirectoryDeletionCheck } from '../../../../shared/file-watch/windows-deleted-directory-watch'
import { TOPOD_MANAGED_STOP_PREPARE_DEADLINE_MS } from './topod-stop-deadlines'
import { runBoundedTopodStopPrepare } from './topod-bounded-stop-prepare'

export type TopodStopRequestListener = { close(): void }

const DEFAULT_POLL_INTERVAL_MS = 1_000

function listenForRequest<T>(
  requestPath: string,
  consume: (path: string) => T | null,
  onRequest: (request: T) => void,
  pollIntervalMs: number
): TopodStopRequestListener {
  let closed = false
  let lastFailure: string | null = null
  const check = (): void => {
    if (closed) {
      return
    }
    let request: T | null
    try {
      request = consume(requestPath)
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) {
        const failure = error instanceof Error ? error.message : String(error)
        if (failure !== lastFailure) {
          lastFailure = failure
          console.error(`[topod] refused stop request at ${requestPath}:`, error)
        }
      }
      return
    }
    if (request === null) {
      return
    }
    closed = true
    stop()
    onRequest(request)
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
        check()
      }
    })
    watcher.on('error', (error) => console.error('[topod] stop-request watcher failed:', error))
    watcher.unref()
  } catch (error) {
    // Polling still delivers requests when filesystem watching fails.
    console.error('[topod] stop-request watcher could not start:', error)
  }
  const poll = setInterval(check, pollIntervalMs)
  poll.unref()
  const stop = (): void => {
    watcher?.close()
    clearInterval(poll)
  }
  check()
  return {
    close: () => {
      closed = true
      stop()
    }
  }
}

export function installTopodStopRequestListeners(
  onRequest: (managedStop?: TopodManagedStopRequest) => void,
  options: {
    installRoot: string
    managedStop?: TopodManagedStopContext
    /** Optional bounded preparation before onRequest; callers may instead prepare inside shutdown. */
    beforeManagedStop?: (request: TopodManagedStopRequest, signal: AbortSignal) => Promise<void>
    prepareDeadlineMs?: number
    pollIntervalMs?: number
  }
): TopodStopRequestListener {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const prepareDeadlineMs = Math.max(
    0,
    options.prepareDeadlineMs ?? TOPOD_MANAGED_STOP_PREPARE_DEADLINE_MS
  )
  // Initial checks can close listeners synchronously before setup returns.
  let closed = false
  const listeners: TopodStopRequestListener[] = []
  const close = (): void => {
    closed = true
    for (const listener of listeners) {
      listener.close()
    }
  }
  void access(options.installRoot, constants.W_OK).then(
    () => {
      if (closed) {
        return
      }
      listeners.push(
        listenForRequest(
          join(options.installRoot, TOPOD_STOP_REQUEST_FILENAME),
          (path) => {
            try {
              unlinkSync(path)
              return true
            } catch (error) {
              if (hasErrorCode(error, 'EACCES') || hasErrorCode(error, 'EROFS')) {
                return null
              }
              throw error
            }
          },
          () => {
            close()
            onRequest()
          },
          pollIntervalMs
        )
      )
    },
    () => {
      // Read-only or inaccessible install root cannot receive slot stop files.
    }
  )
  const managedStop = options.managedStop
  if (managedStop) {
    const prepare = options.beforeManagedStop
    listeners.push(
      listenForRequest(
        topodManagedStopRequestPath(managedStop.instance),
        (path) => {
          const request = validateTopodManagedStopRequest(managedStop, path)
          const decision = claimTopodManagedStopDecision(request, 'dispatched', () =>
            ownsTopodStopAdmissionFence(request)
          )
          if (decision !== 'dispatched') {
            cancelTopodManagedStop(request, decision)
            if (decision === 'canceled') {
              throw new Error('topod_managed_stop_canceled')
            }
            return null
          }
          if (request.admissionDeadline !== undefined) {
            holdTopodTerminalAdmissionUntilExit()
          }
          return request
        },
        (request) => {
          close()
          if (!prepare) {
            onRequest(request)
            return
          }
          void runBoundedTopodStopPrepare(
            (signal) => prepare(request, signal),
            prepareDeadlineMs,
            `[topod] managed stop preparation exceeded ${prepareDeadlineMs}ms — continuing shutdown`
          ).finally(() => onRequest(request))
        },
        pollIntervalMs
      )
    )
  }
  return { close }
}
