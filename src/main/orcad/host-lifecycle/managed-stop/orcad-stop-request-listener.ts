// Consume slot stop files; retain validated instance-bound requests as evidence until exit is proven.
import { unlinkSync, watch, type FSWatcher } from 'node:fs'
import { access, constants } from 'node:fs/promises'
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
import { cancelOrcadManagedStop } from './orcad-managed-stop-cancellation'
import {
  holdOrcadTerminalAdmissionUntilExit,
  ownsOrcadStopAdmissionFence
} from './orcad-stop-terminal-admission'
import { hasErrorCode } from '../../../daemon/endpoint/identity/daemon-process-inspection'
import { watchedDirectoryDeletionCheck } from '../../../../shared/file-watch/windows-deleted-directory-watch'
import { errorMessage } from '../../../../shared/errors/error-message'
import { ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS } from './orcad-stop-deadlines'
import { runBoundedOrcadStopPrepare } from './orcad-bounded-stop-prepare'

export type OrcadStopRequestListener = { close(): void }

const DEFAULT_POLL_INTERVAL_MS = 1_000

function listenForRequest<T>(
  requestPath: string,
  consume: (path: string) => T | null,
  onRequest: (request: T) => void,
  pollIntervalMs: number
): OrcadStopRequestListener {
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
        const failure = errorMessage(error)
        if (failure !== lastFailure) {
          lastFailure = failure
          console.error(`[orcad] refused stop request at ${requestPath}:`, error)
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
    watcher.on('error', (error) => console.error('[orcad] stop-request watcher failed:', error))
    watcher.unref()
  } catch (error) {
    // Polling still delivers requests when filesystem watching fails.
    console.error('[orcad] stop-request watcher could not start:', error)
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

export function installOrcadStopRequestListeners(
  onRequest: (managedStop?: OrcadManagedStopRequest) => void,
  options: {
    installRoot: string
    managedStop?: OrcadManagedStopContext
    /** Optional bounded preparation before onRequest; callers may instead prepare inside shutdown. */
    beforeManagedStop?: (request: OrcadManagedStopRequest, signal: AbortSignal) => Promise<void>
    prepareDeadlineMs?: number
    pollIntervalMs?: number
  }
): OrcadStopRequestListener {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const prepareDeadlineMs = Math.max(
    0,
    options.prepareDeadlineMs ?? ORCAD_MANAGED_STOP_PREPARE_DEADLINE_MS
  )
  // Initial checks can close listeners synchronously before setup returns.
  let closed = false
  const listeners: OrcadStopRequestListener[] = []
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
          join(options.installRoot, ORCAD_STOP_REQUEST_FILENAME),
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
        orcadManagedStopRequestPath(managedStop.instance),
        (path) => {
          const request = validateOrcadManagedStopRequest(managedStop, path)
          const decision = claimOrcadManagedStopDecision(request, 'dispatched', () =>
            ownsOrcadStopAdmissionFence(request)
          )
          if (decision !== 'dispatched') {
            cancelOrcadManagedStop(request, decision)
            if (decision === 'canceled') {
              throw new Error('orcad_managed_stop_canceled')
            }
            return null
          }
          if (request.admissionDeadline !== undefined) {
            holdOrcadTerminalAdmissionUntilExit()
          }
          return request
        },
        (request) => {
          close()
          if (!prepare) {
            onRequest(request)
            return
          }
          void runBoundedOrcadStopPrepare(
            (signal) => prepare(request, signal),
            prepareDeadlineMs,
            `[orcad] managed stop preparation exceeded ${prepareDeadlineMs}ms — continuing shutdown`
          ).finally(() => onRequest(request))
        },
        pollIntervalMs
      )
    )
  }
  return { close }
}
