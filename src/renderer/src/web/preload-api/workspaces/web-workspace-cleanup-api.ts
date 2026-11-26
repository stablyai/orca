import type { PreloadApi } from '../../../../../preload/api-types'
import type { WorkspaceCleanupScanStreamFrame } from '../../../../../shared/rpc-contract/workspace-cleanup/workspace-cleanup-scan-params'
import {
  WORKSPACE_CLEANUP_CLASSIFIER_VERSION,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupDismissArgs,
  type WorkspaceCleanupDismissal,
  type WorkspaceCleanupScanArgs,
  type WorkspaceCleanupScanError,
  type WorkspaceCleanupScanProgress,
  type WorkspaceCleanupScanResult
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getWorkspaceCleanupHostIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { callRuntimeResultWithOwner } from '../../runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  requireActiveEnvironment
} from '../../runtime/client/web-runtime-session'
import { UI_STORAGE_KEY, noopUnsubscribe, readJson } from '../web-storage'

/** The paired host streams progress ticks, then its result; closing the stream cancels its scan. */
const SCAN_STREAM_METHOD = 'workspaceCleanup.scanStream'

/** A fleet scan streams git status for minutes; the unary fallback has no ticks, so budget it directly. */
const UNARY_SCAN_FALLBACK_TIMEOUT_MS = 6 * 60_000

const activeStreamsByScanId = new Map<string, { unsubscribe: () => void; cancel: () => void }>()

function stampScanOwner<T extends WorkspaceCleanupCandidate | WorkspaceCleanupScanError>(
  rows: readonly T[],
  hostId: string
): T[] {
  return rows.map((row) => ({ ...row, executionHostId: hostId }))
}

/** The host names its repos with its own spelling; this window names that host runtime:E. */
function stampScanResultOwner<
  T extends {
    candidates: WorkspaceCleanupCandidate[]
    errors: WorkspaceCleanupScanError[]
  }
>(scan: T, hostId: string): T {
  return {
    ...scan,
    candidates: stampScanOwner(scan.candidates, hostId),
    errors: stampScanOwner(scan.errors, hostId)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isWorkspaceCleanupScanProgress(value: unknown): value is WorkspaceCleanupScanProgress {
  return (
    isRecord(value) &&
    typeof value.scanId === 'string' &&
    typeof value.scannedAt === 'number' &&
    typeof value.scannedWorktreeCount === 'number' &&
    typeof value.totalWorktreeCount === 'number' &&
    Array.isArray(value.candidates) &&
    Array.isArray(value.errors)
  )
}

function isWorkspaceCleanupScanResult(value: unknown): value is WorkspaceCleanupScanResult {
  return (
    isRecord(value) &&
    typeof value.scannedAt === 'number' &&
    Array.isArray(value.candidates) &&
    Array.isArray(value.errors)
  )
}

function readScanStreamFrame(result: unknown): WorkspaceCleanupScanStreamFrame | null {
  if (!isRecord(result)) {
    return null
  }
  if (result.kind === 'progress' && isWorkspaceCleanupScanProgress(result.progress)) {
    return { kind: 'progress', progress: result.progress }
  }
  if (result.kind === 'result' && isWorkspaceCleanupScanResult(result.result)) {
    return { kind: 'result', result: result.result }
  }
  return null
}

/** Runs the paired host's scan; progress streams only from hosts that answer scanStream. */
async function scanPairedHost(
  args: WorkspaceCleanupScanArgs | undefined,
  onProgress: ((progress: WorkspaceCleanupScanProgress) => void) | undefined
): Promise<WorkspaceCleanupScanResult> {
  const environment = requireActiveEnvironment()
  const hostId = toRuntimeExecutionHostId(environment.id)
  const scanId = args?.scanId ?? createNonSecureContextUuid()
  const params: WorkspaceCleanupScanArgs = { ...args, scanId }
  return new Promise<WorkspaceCleanupScanResult>((resolve, reject) => {
    let settled = false
    let subscription: { unsubscribe: () => void } | null = null
    let fallbackUnary = false
    const detach = (): void => {
      activeStreamsByScanId.delete(scanId)
      subscription?.unsubscribe()
      subscription = null
    }
    const settle = (result: WorkspaceCleanupScanResult): void => {
      if (settled) {
        return
      }
      settled = true
      detach()
      resolve(stampScanResultOwner(result, hostId))
    }
    const fail = (error: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      detach()
      reject(error)
    }
    const entry = {
      unsubscribe: () => detach(),
      cancel: () => fail(new Error('Workspace cleanup scan cancelled'))
    }
    activeStreamsByScanId.set(scanId, entry)
    void getClientForEnvironment(environment)
      .subscribe(SCAN_STREAM_METHOD, params, {
        onResponse: (response) => {
          if (!response.ok) {
            // An older host only knows the unary scan: same work, no progress ticks.
            if (!fallbackUnary && hasRuntimeRpcErrorCode(response.error, 'method_not_found')) {
              fallbackUnary = true
              detach()
              void callRuntimeResultWithOwner<WorkspaceCleanupScanResult>(
                'workspaceCleanup.scan',
                params,
                UNARY_SCAN_FALLBACK_TIMEOUT_MS
              )
                .then(({ result }) => settle(result))
                .catch(fail)
              return
            }
            fail(response.error)
            return
          }
          const frame = readScanStreamFrame(response.result)
          if (!frame) {
            return
          }
          if (frame.kind === 'progress') {
            onProgress?.(stampScanResultOwner(frame.progress, hostId))
            return
          }
          settle(frame.result)
        },
        onError: fail,
        // A restart or dropped socket ends the scan; the rescan the view triggers is the recovery.
        onClose: () => fail(new Error('Workspace cleanup scan stream closed'))
      })
      .then((handle) => {
        // The stream never starts once a fallback or a first frame settled this scan.
        if (settled || fallbackUnary) {
          handle.unsubscribe()
          return
        }
        subscription = handle
      })
      .catch(fail)
  })
}

function cancelPairedHostScan(scanId: string): Promise<boolean> {
  const entry = activeStreamsByScanId.get(scanId)
  if (!entry) {
    return Promise.resolve(false)
  }
  entry.cancel()
  return Promise.resolve(true)
}

/** The paired host's last fleet scan; null when it has none, is older, or is unreachable. */
async function readPairedHostCachedScan(): Promise<WorkspaceCleanupScanResult | null> {
  try {
    const { result, hostId } = await callRuntimeResultWithOwner<WorkspaceCleanupScanResult | null>(
      'workspaceCleanup.getCachedScan'
    )
    return result ? stampScanResultOwner(result, hostId) : null
  } catch {
    // Hydration is best-effort; the rescan that follows is the recovery.
    return null
  }
}

/** Same acceptance rules as desktop main: a bad row would silently un-ignore nothing forever. */
function isPersistableDismissal(dismissal: WorkspaceCleanupDismissal): boolean {
  return (
    dismissal.classifierVersion === WORKSPACE_CLEANUP_CLASSIFIER_VERSION &&
    typeof dismissal.worktreeId === 'string' &&
    typeof dismissal.fingerprint === 'string' &&
    (dismissal.executionHostId === undefined ||
      parseExecutionHostId(dismissal.executionHostId) !== null)
  )
}

function nextDismissals(
  current: Record<string, WorkspaceCleanupDismissal>,
  args: WorkspaceCleanupDismissArgs
): Record<string, WorkspaceCleanupDismissal> {
  const next = { ...current }
  for (const worktreeId of args.removedWorktreeIds ?? []) {
    for (const [identity, dismissal] of Object.entries(next)) {
      if (dismissal.worktreeId === worktreeId) {
        delete next[identity]
      }
    }
  }
  for (const key of args.restoredDismissalKeys ?? []) {
    delete next[key]
  }
  for (const dismissal of args.dismissals ?? []) {
    if (isPersistableDismissal(dismissal)) {
      next[getWorkspaceCleanupDismissalIdentity(dismissal)] = dismissal
    }
  }
  return next
}

function getWorkspaceCleanupDismissalIdentity(dismissal: WorkspaceCleanupDismissal): string {
  return dismissal.executionHostId
    ? getWorkspaceCleanupHostIdentity(dismissal.executionHostId, dismissal.worktreeId)
    : dismissal.worktreeId
}

async function persistWebDismissals(args: WorkspaceCleanupDismissArgs): Promise<void> {
  // The dismissals map only; the ui.set merge keeps every other UI field.
  const current = readJson<{
    workspaceCleanup?: { dismissals?: Record<string, WorkspaceCleanupDismissal> }
  }>(UI_STORAGE_KEY, {}).workspaceCleanup?.dismissals
  await window.api.ui.set({
    workspaceCleanup: { dismissals: nextDismissals(current ?? {}, args) }
  })
}

export function createWorkspaceCleanupApi(): NonNullable<Partial<PreloadApi>['workspaceCleanup']> {
  return {
    scan: (args, onProgress) => scanPairedHost(args, onProgress),
    cancelScan: cancelPairedHostScan,
    getCachedScan: readPairedHostCachedScan,
    dismiss: persistWebDismissals,
    clearDismissals: () => window.api.ui.set({ workspaceCleanup: { dismissals: {} } }),
    // The host's cleanup runner runs for its own desktop windows; no web surface watches it yet.
    onRunFinished: () => noopUnsubscribe
  }
}
