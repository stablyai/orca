import type { PreloadApi } from '../../../../../preload/api-types'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceAnalyzeResult,
  WorkspaceSpaceScanProgress
} from '../../../../../shared/workspace-disk-space/workspace-space-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  requireActiveEnvironmentOrNull
} from '../../runtime/client/web-runtime-session'

// Desktop-only Space window coordination members are absent here: the web client has no
// separate window, so openSpacePage routes to the in-app Space view instead.

const RESUBSCRIBE_DELAY_MS = 5_000

// A cold scan of many worktrees runs well past the 30s RPC default; match the server's
// 5-minute scan worker budget with a minute of headroom.
const SCAN_RPC_TIMEOUT_MS = 6 * 60_000

const listeners = new Set<(progress: WorkspaceSpaceScanProgress) => void>()
let stream: { unsubscribe: () => void } | null = null
let streamStarting = false
let resubscribeTimer: ReturnType<typeof setTimeout> | null = null

function isScanProgress(value: unknown): value is WorkspaceSpaceScanProgress {
  return (
    typeof value === 'object' &&
    value !== null &&
    'scanId' in value &&
    'state' in value &&
    typeof value.scanId === 'string' &&
    typeof value.state === 'string'
  )
}

function publishProgress(progress: WorkspaceSpaceScanProgress): void {
  for (const listener of listeners) {
    listener(progress)
  }
}

function scheduleResubscribe(): void {
  stream = null
  if (resubscribeTimer || listeners.size === 0) {
    return
  }
  resubscribeTimer = setTimeout(() => {
    resubscribeTimer = null
    startStream()
  }, RESUBSCRIBE_DELAY_MS)
}

function startStream(): void {
  if (stream || streamStarting || listeners.size === 0) {
    return
  }
  const environment = requireActiveEnvironmentOrNull()
  if (!environment) {
    scheduleResubscribe()
    return
  }
  streamStarting = true
  let handle: { unsubscribe: () => void } | null = null
  // Start in the promise chain: disconnected getClientForEnvironment throws synchronously, but streamStarting must reset for resubscribe.
  void Promise.resolve()
    .then(() =>
      getClientForEnvironment(environment).subscribe('workspaceSpace.subscribeProgress', null, {
        onResponse: (response) => {
          if (response.ok && isScanProgress(response.result)) {
            publishProgress(response.result)
          }
        },
        onError: () => {
          if (stream === handle) {
            scheduleResubscribe()
          }
        },
        onClose: () => {
          if (stream === handle) {
            scheduleResubscribe()
          }
        }
      })
    )
    .then((subscription) => {
      handle = subscription
      stream = subscription
      if (listeners.size === 0) {
        stopStream()
      }
    })
    .catch(() => scheduleResubscribe())
    .finally(() => {
      streamStarting = false
    })
}

function stopStream(): void {
  if (resubscribeTimer) {
    clearTimeout(resubscribeTimer)
    resubscribeTimer = null
  }
  const current = stream
  stream = null
  current?.unsubscribe()
}

export function createWebWorkspaceSpaceApi(): NonNullable<Partial<PreloadApi>['workspaceSpace']> {
  return {
    analyze: () =>
      callRuntimeResult<WorkspaceSpaceAnalyzeResult>(
        'workspaceSpace.analyze',
        null,
        SCAN_RPC_TIMEOUT_MS
      ),
    getCachedAnalysis: () =>
      callRuntimeResult<WorkspaceSpaceAnalysis | null>('workspaceSpace.getCachedAnalysis'),
    cancel: async () =>
      (await callRuntimeResult<{ cancelled: boolean }>('workspaceSpace.cancel')).cancelled,
    onProgress: (callback) => {
      listeners.add(callback)
      startStream()
      return () => {
        listeners.delete(callback)
        if (listeners.size === 0) {
          stopStream()
        }
      }
    }
  }
}
