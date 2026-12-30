import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { translate } from '@/i18n/i18n'
import type { PreloadApi } from '../../../../../preload/api-types'
import type { WorkspaceCleanupScanStreamFrame } from '../../../../../shared/rpc-contract/workspace-cleanup/workspace-cleanup-scan-params'
import {
  WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupDismissArgs,
  type WorkspaceCleanupScanArgs,
  type WorkspaceCleanupScanError,
  type WorkspaceCleanupScanProgress,
  type WorkspaceCleanupScanResult
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { applyWorkspaceCleanupDismissArgs } from '../../../../../shared/workspace-cleanup/workspace-cleanup-ui-state'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import {
  callEnvironmentEnvelope,
  callRuntimeResultWithOwner
} from '../../runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  manuallyDisconnectedEnvironmentIds,
  requireActiveEnvironment
} from '../../runtime/client/web-runtime-session'
import { noopUnsubscribe } from '../web-storage'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

const SCAN_STREAM_METHOD = 'workspaceCleanup.scanStream'
// Broad scans across large fleets can take minutes; unary fallback has no progress ticks.
const UNARY_SCAN_FALLBACK_TIMEOUT_MS = 6 * 60_000

const activeScansById = new Map<string, { cancel: () => void }>()

/** The host answers in its own spelling; this window names that host runtime:E. */
function stampScanResultOwner<
  T extends {
    candidates: WorkspaceCleanupCandidate[]
    errors: WorkspaceCleanupScanError[]
  }
>(scan: T, hostId: string): T {
  return {
    ...scan,
    candidates: scan.candidates.map((row) => ({ ...row, executionHostId: hostId })),
    errors: scan.errors.map((row) => ({ ...row, executionHostId: hostId }))
  }
}

function isWorkspaceCleanupScanResult(value: unknown): value is WorkspaceCleanupScanResult {
  return (
    isPlainRecord(value) &&
    typeof value.scannedAt === 'number' &&
    Array.isArray(value.candidates) &&
    Array.isArray(value.errors)
  )
}

function isWorkspaceCleanupScanProgress(value: unknown): value is WorkspaceCleanupScanProgress {
  return (
    isPlainRecord(value) &&
    typeof value.scanId === 'string' &&
    typeof value.scannedWorktreeCount === 'number' &&
    typeof value.totalWorktreeCount === 'number' &&
    isWorkspaceCleanupScanResult(value)
  )
}

function readScanStreamFrame(result: unknown): WorkspaceCleanupScanStreamFrame | null {
  if (!isPlainRecord(result)) {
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

function toScanError(error: unknown): Error {
  if (error instanceof Error) {
    return error
  }
  if (isPlainRecord(error) && typeof error.message === 'string' && error.message.length > 0) {
    return new Error(error.message)
  }
  return new Error(String(error))
}

function isUnsupportedStreamError(error: unknown): boolean {
  return isMethodMissing(error, HOSTS_BEFORE.v1_4_285) || hasRuntimeRpcErrorCode(error, 'forbidden')
}

function buildScanRpcParams(
  args?: WorkspaceCleanupScanArgs
): Omit<WorkspaceCleanupScanArgs, 'worktreeId' | 'scanId'> {
  const requestedIds = args?.worktreeId ? [args.worktreeId] : args?.worktreeIds
  const worktreeIds = requestedIds?.slice(0, WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT)
  return {
    ...(worktreeIds !== undefined ? { worktreeIds } : {}),
    ...(args?.catalogPassId ? { catalogPassId: args.catalogPassId } : {}),
    ...(args?.skipGitWorktreeIds !== undefined
      ? { skipGitWorktreeIds: args.skipGitWorktreeIds }
      : {}),
    ...(args?.includeAllWorkspaces !== undefined
      ? { includeAllWorkspaces: args.includeAllWorkspaces }
      : {}),
    // Main refreshes activity for a single target implicitly; the batch form needs it said.
    ...(args?.worktreeId !== undefined
      ? { refreshActivity: true }
      : args?.refreshActivity !== undefined
        ? { refreshActivity: args.refreshActivity }
        : {})
  }
}

/** Runs the paired host's scan, streaming progress when supported and falling back to unary RPC otherwise. */
function scanPairedHost(
  args: WorkspaceCleanupScanArgs | undefined,
  onProgress: ((progress: WorkspaceCleanupScanProgress) => void) | undefined
): Promise<WorkspaceCleanupScanResult> {
  const environment = requireActiveEnvironment()
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return Promise.reject(
      new Error(
        translate(
          'components.workspace.cleanup.scan.pairedServerDisconnected',
          'The paired Orca server is disconnected.'
        )
      )
    )
  }
  const hostId = toRuntimeExecutionHostId(environment.id)
  const scanId = args?.scanId ?? createNonSecureContextUuid()
  const rpcParams = buildScanRpcParams(args)
  activeScansById.get(scanId)?.cancel()

  return new Promise<WorkspaceCleanupScanResult>((resolve, reject) => {
    const abortController = new AbortController()
    let settled = false
    let fallingBackToUnary = false
    let subscription: { unsubscribe: () => void } | null = null

    const closeStream = (): void => {
      subscription?.unsubscribe()
      subscription = null
    }
    const release = (): void => {
      abortController.abort()
      closeStream()
      if (activeScansById.get(scanId) === entry) {
        activeScansById.delete(scanId)
      }
    }
    const settle = (result: WorkspaceCleanupScanResult): void => {
      if (settled) {
        return
      }
      settled = true
      release()
      resolve(stampScanResultOwner(result, hostId))
    }
    const fail = (error: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      release()
      reject(toScanError(error))
    }
    const entry = {
      cancel: () => fail(new Error('Workspace cleanup scan cancelled'))
    }
    activeScansById.set(scanId, entry)

    void getClientForEnvironment(environment)
      .subscribe(
        SCAN_STREAM_METHOD,
        { ...rpcParams, scanId },
        {
          onResponse: (response) => {
            if (settled) {
              return
            }
            if (!response.ok) {
              if (!fallingBackToUnary && isUnsupportedStreamError(response.error)) {
                fallingBackToUnary = true
                // Keep the scan registered while the unary request runs so cancelScan still stops waiting.
                closeStream()
                void callEnvironmentEnvelope(
                  environment.id,
                  'workspaceCleanup.scan',
                  rpcParams,
                  UNARY_SCAN_FALLBACK_TIMEOUT_MS
                )
                  .then((envelope) => settle(unwrapRuntimeRpcResult(envelope)))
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
          onError: (error) => {
            if (!fallingBackToUnary) {
              fail(error)
            }
          },
          onClose: () => {
            if (!fallingBackToUnary) {
              fail(
                new Error(
                  translate(
                    'components.workspace.cleanup.scan.pairedScanStreamClosed',
                    'Workspace cleanup scan stream closed'
                  )
                )
              )
            }
          }
        },
        { signal: abortController.signal }
      )
      .then((handle) => {
        if (settled || fallingBackToUnary) {
          handle.unsubscribe()
          return
        }
        subscription = handle
      })
      .catch((error) => {
        if (!fallingBackToUnary) {
          fail(error)
        }
      })
  })
}

function cancelPairedHostScan(scanId: string): Promise<boolean> {
  const entry = activeScansById.get(scanId)
  if (!entry) {
    return Promise.resolve(false)
  }
  entry.cancel()
  return Promise.resolve(true)
}

/** Best-effort hydration of the paired host's persisted broad scan snapshot. */
async function readPairedHostCachedScan(): Promise<WorkspaceCleanupScanResult | null> {
  try {
    const { result, hostId } = await callRuntimeResultWithOwner<unknown>(
      'workspaceCleanup.getCachedScan'
    )
    return isWorkspaceCleanupScanResult(result) ? stampScanResultOwner(result, hostId) : null
  } catch {
    return null
  }
}

async function persistWebDismissals(args: WorkspaceCleanupDismissArgs): Promise<void> {
  // Read current host UI state first so another client's dismissals are not overwritten.
  const current = (await window.api.ui.get()).workspaceCleanup?.dismissals
  await window.api.ui.set({
    workspaceCleanup: { dismissals: applyWorkspaceCleanupDismissArgs(current, args) }
  })
}

export function createWorkspaceCleanupApi(): NonNullable<Partial<PreloadApi>['workspaceCleanup']> {
  return {
    scan: (args, onProgress) => scanPairedHost(args, onProgress),
    cancelScan: cancelPairedHostScan,
    getCachedScan: readPairedHostCachedScan,
    dismiss: persistWebDismissals,
    clearDismissals: () => window.api.ui.set({ workspaceCleanup: { dismissals: {} } }),
    // Explicit undefined prevents the web fallback proxy from standing in for desktop-only prune IPC.
    beginRemovalSnapshotPruneBatch: undefined,
    recordRemovalSnapshotPrune: undefined,
    finishRemovalSnapshotPruneBatch: undefined,
    // A paired server's notices arrive on the runtime client-event stream.
    onRunFinished: () => noopUnsubscribe,
    onCodexHistorySizeChanged: () => noopUnsubscribe
  }
}
