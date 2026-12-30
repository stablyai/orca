import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { translate } from '@/i18n/i18n'
import type { PreloadApi } from '../../../../../preload/api-types'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type {
  WorkspaceSpaceAnalyzeResult,
  WorkspaceSpaceScanProgress
} from '../../../../../shared/workspace-disk-space/workspace-space-types'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import {
  callEnvironmentEnvelope,
  pinnedWebSubscriptionOptions
} from '../../runtime/client/web-runtime-calls'
import {
  getClientForEnvironment,
  manuallyDisconnectedEnvironmentIds,
  requireActiveEnvironment,
  requireActiveEnvironmentOrNull
} from '../../runtime/client/web-runtime-session'
import { isSameRuntimeEnvironment } from '../preferences/web-preference-normalization'
import {
  fetchPagedWorkspaceSpaceAnalysis,
  fetchPairedCachedWorkspaceSpaceAnalysis
} from './web-workspace-space-cached'
import {
  isWorkspaceSpaceAnalyzeResult,
  readAnalyzeStreamFrame,
  stampAnalyzeResultOwner,
  stampProgressOwner,
  toAnalyzeError
} from './web-workspace-space-frames'

const ANALYZE_STREAM_METHOD = 'workspaceSpace.analyzeStream'
const ANALYZE_UNARY_METHOD = 'workspaceSpace.analyze'
const CANCEL_METHOD = 'workspaceSpace.cancel'
// Cold scans across large remote fleets (100+ worktrees) can take several minutes.
const UNARY_ANALYZE_FALLBACK_TIMEOUT_MS = 6 * 60_000
const CANCEL_RPC_TIMEOUT_MS = 10_000

function isUnsupportedStreamError(error: unknown): boolean {
  return isMethodMissing(error, HOSTS_BEFORE.v1_4_313) || hasRuntimeRpcErrorCode(error, 'forbidden')
}

export function createWebWorkspaceSpaceApi(): PreloadApi['workspaceSpace'] {
  const progressListeners = new Set<(progress: WorkspaceSpaceScanProgress) => void>()
  const activeScans = new Set<{ cancel: () => void }>()

  const emitProgress = (progress: WorkspaceSpaceScanProgress): void => {
    for (const listener of progressListeners) {
      try {
        listener(progress)
      } catch {
        // One listener error must not disrupt scan settlement.
      }
    }
  }

  const analyze = async (): Promise<WorkspaceSpaceAnalyzeResult> => {
    const environment = requireActiveEnvironment()
    if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
      throw new Error(
        translate(
          'components.workspace.cleanup.scan.pairedServerDisconnected',
          'The paired Orca server is disconnected.'
        )
      )
    }
    const hostId = toRuntimeExecutionHostId(environment.id)
    const expectedRevision = environment.pairingRevision ?? environment.createdAt
    const scanId = createNonSecureContextUuid()
    const streamAbortController = new AbortController()
    const pageAbortController = new AbortController()
    let settled = false
    let fallingBackToUnary = false
    let fetchingPages = false
    let subscription: { unsubscribe: () => void } | null = null

    return new Promise<WorkspaceSpaceAnalyzeResult>((resolve, reject) => {
      const closeStream = (): void => {
        streamAbortController.abort()
        subscription?.unsubscribe()
        subscription = null
      }
      const finish = (outcome: () => void): void => {
        if (settled) {
          return
        }
        settled = true
        activeScans.delete(entry)
        pageAbortController.abort()
        closeStream()
        outcome()
      }
      const fail = (error: unknown): void => {
        finish(() => reject(toAnalyzeError(error)))
      }
      const settleResult = (result: WorkspaceSpaceAnalyzeResult): void => {
        if (!isSameRuntimeEnvironment(requireActiveEnvironmentOrNull(), environment)) {
          finish(() => resolve({ ok: false, cancelled: true }))
          return
        }
        let stamped: WorkspaceSpaceAnalyzeResult
        try {
          stamped = stampAnalyzeResultOwner(result, hostId)
        } catch (error) {
          fail(error)
          return
        }
        finish(() => resolve(stamped))
      }
      const entry = {
        cancel: () => {
          const shouldCancelUnary = fallingBackToUnary
          finish(() => resolve({ ok: false, cancelled: true }))
          if (
            shouldCancelUnary &&
            isSameRuntimeEnvironment(requireActiveEnvironmentOrNull(), environment) &&
            !manuallyDisconnectedEnvironmentIds.has(environment.id)
          ) {
            // Dedicated stream close aborts host work; unary fallback shares this client's connectionId.
            void callEnvironmentEnvelope(
              environment.id,
              CANCEL_METHOD,
              { scanId },
              CANCEL_RPC_TIMEOUT_MS,
              expectedRevision
            ).catch(() => {})
          }
        }
      }
      activeScans.add(entry)

      void getClientForEnvironment(environment)
        .subscribe(
          ANALYZE_STREAM_METHOD,
          { scanId },
          {
            onResponse: (response) => {
              if (settled) {
                return
              }
              if (!response.ok) {
                if (!fallingBackToUnary && isUnsupportedStreamError(response.error)) {
                  fallingBackToUnary = true
                  closeStream()
                  void callEnvironmentEnvelope(
                    environment.id,
                    ANALYZE_UNARY_METHOD,
                    { scanId },
                    UNARY_ANALYZE_FALLBACK_TIMEOUT_MS,
                    expectedRevision
                  )
                    .then((envelope) => {
                      const unaryResult = unwrapRuntimeRpcResult(envelope)
                      if (!isWorkspaceSpaceAnalyzeResult(unaryResult)) {
                        throw new Error('Invalid workspace space analysis response')
                      }
                      settleResult(unaryResult)
                    })
                    .catch(fail)
                  return
                }
                fail(response.error)
                return
              }
              const frame = readAnalyzeStreamFrame(response.result)
              if (!frame) {
                return
              }
              if (frame.kind === 'invalid-result') {
                fail(new Error('Invalid workspace space analysis response'))
                return
              }
              if (frame.kind === 'progress') {
                if (isSameRuntimeEnvironment(requireActiveEnvironmentOrNull(), environment)) {
                  emitProgress(stampProgressOwner(frame.progress, hostId))
                }
                return
              }
              if (frame.kind === 'result') {
                settleResult(frame.result)
                return
              }
              fetchingPages = true
              closeStream()
              void fetchPagedWorkspaceSpaceAnalysis(environment, {
                analysisId: frame.analysisId,
                signal: pageAbortController.signal
              })
                .then((analysis) => {
                  if (!analysis || pageAbortController.signal.aborted) {
                    finish(() => resolve({ ok: false, cancelled: true }))
                    return
                  }
                  finish(() => resolve({ ok: true, analysis }))
                })
                .catch((error) => {
                  if (pageAbortController.signal.aborted) {
                    finish(() => resolve({ ok: false, cancelled: true }))
                    return
                  }
                  fail(error)
                })
            },
            onError: (error) => {
              if (!fallingBackToUnary && !fetchingPages) {
                fail(error)
              }
            },
            onClose: () => {
              if (!fallingBackToUnary && !fetchingPages) {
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
          {
            signal: streamAbortController.signal,
            ...pinnedWebSubscriptionOptions(
              environment.id,
              expectedRevision,
              environment.runtimeId ?? undefined
            )
          }
        )
        .then((handle) => {
          if (settled || fallingBackToUnary || fetchingPages) {
            handle.unsubscribe()
            return
          }
          subscription = handle
        })
        .catch((error) => {
          if (!fallingBackToUnary && !fetchingPages) {
            fail(error)
          }
        })
    })
  }

  const cancel = (): Promise<boolean> => {
    if (activeScans.size === 0) {
      return Promise.resolve(false)
    }
    for (const scan of activeScans) {
      scan.cancel()
    }
    return Promise.resolve(true)
  }

  return {
    analyze,
    getCachedAnalysis: fetchPairedCachedWorkspaceSpaceAnalysis,
    cancel,
    onProgress: (callback) => {
      progressListeners.add(callback)
      return () => {
        progressListeners.delete(callback)
      }
    },
    // Explicit undefined prevents the web fallback proxy from intercepting desktop-only separate-window APIs
    // (e.g. openWindow must be undefined so Review opens the in-app Space view instead of a no-op stub).
    openWindow: undefined,
    publishWindowState: undefined,
    requestWindowState: undefined,
    onWindowStateRequested: undefined,
    onWindowClosed: undefined,
    onWindowState: undefined,
    revealWorktree: undefined,
    onRevealWorktree: undefined,
    requestWorktreeRefresh: undefined,
    onWorktreeRefreshRequested: undefined,
    requestIssueRefresh: undefined,
    onIssueRefreshRequested: undefined,
    publishWindowAnalysis: undefined,
    onWindowAnalysis: undefined
  }
}
