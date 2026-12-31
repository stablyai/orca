import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { WorkspaceSpaceAnalysis } from '../../../../../shared/workspace-disk-space/workspace-space-types'
import { unwrapRuntimeRpcResult } from '../../../runtime/rpc/calls/runtime-rpc-result'
import type { StoredWebRuntimeEnvironment } from '../../pairing/web-runtime-environment'
import { callEnvironmentEnvelope } from '../../runtime/client/web-runtime-calls'
import {
  manuallyDisconnectedEnvironmentIds,
  requireActiveEnvironmentOrNull
} from '../../runtime/client/web-runtime-session'
import { isSameRuntimeEnvironment } from '../preferences/web-preference-normalization'
import {
  createPagedAnalysisAssembler,
  isWorkspaceSpaceAnalysis,
  readAnalysisPageResponse,
  stampAnalysisOwner
} from './web-workspace-space-frames'

const ANALYSIS_PAGE_METHOD = 'workspaceSpace.getAnalysisPage'
const CACHED_ANALYSIS_UNARY_METHOD = 'workspaceSpace.getCachedAnalysis'
const ANALYSIS_PAGE_TIMEOUT_MS = 30_000

function isUnsupportedPageMethodError(error: unknown): boolean {
  return isMethodMissing(error, HOSTS_BEFORE.v1_4_313) || hasRuntimeRpcErrorCode(error, 'forbidden')
}

function isEnvironmentStillActive(environment: StoredWebRuntimeEnvironment): boolean {
  return (
    !manuallyDisconnectedEnvironmentIds.has(environment.id) &&
    isSameRuntimeEnvironment(requireActiveEnvironmentOrNull(), environment)
  )
}

/** Pulls one bounded page at a time so slow paired connections never overflow outbound RPC queues. */
export async function fetchPagedWorkspaceSpaceAnalysis(
  environment: StoredWebRuntimeEnvironment,
  options?: { analysisId?: string; signal?: AbortSignal }
): Promise<WorkspaceSpaceAnalysis | null> {
  const hostId = toRuntimeExecutionHostId(environment.id)
  const expectedRevision = environment.pairingRevision ?? environment.createdAt
  const assembler = createPagedAnalysisAssembler()
  let analysisId = options?.analysisId
  let repoOffset = 0
  let worktreeOffset = 0

  for (;;) {
    if (options?.signal?.aborted || !isEnvironmentStillActive(environment)) {
      return null
    }
    const envelope = await callEnvironmentEnvelope<unknown>(
      environment.id,
      ANALYSIS_PAGE_METHOD,
      {
        ...(analysisId ? { analysisId } : {}),
        repoOffset,
        worktreeOffset
      },
      ANALYSIS_PAGE_TIMEOUT_MS,
      expectedRevision
    )
    if (options?.signal?.aborted || !isEnvironmentStillActive(environment)) {
      return null
    }
    const raw = unwrapRuntimeRpcResult(envelope)
    const parsed = readAnalysisPageResponse(raw)
    if (!parsed) {
      throw new Error('Invalid workspace space analysis page response')
    }
    if (parsed.empty) {
      if (analysisId) {
        throw new Error('Invalid workspace space analysis page response')
      }
      return null
    }
    const step = assembler.push(parsed.page)
    if ('error' in step) {
      throw new Error('Invalid workspace space analysis page response')
    }
    if (step.done) {
      return stampAnalysisOwner(step.analysis, hostId)
    }
    analysisId = step.analysisId
    repoOffset = step.nextRepoOffset
    worktreeOffset = step.nextWorktreeOffset
  }
}

export async function fetchPairedCachedWorkspaceSpaceAnalysis(): Promise<WorkspaceSpaceAnalysis | null> {
  const environment = requireActiveEnvironmentOrNull()
  if (!environment || manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return null
  }
  try {
    return await fetchPagedWorkspaceSpaceAnalysis(environment)
  } catch (error) {
    if (!isUnsupportedPageMethodError(error) || !isEnvironmentStillActive(environment)) {
      return null
    }
  }
  const hostId = toRuntimeExecutionHostId(environment.id)
  const expectedRevision = environment.pairingRevision ?? environment.createdAt
  try {
    const envelope = await callEnvironmentEnvelope<unknown>(
      environment.id,
      CACHED_ANALYSIS_UNARY_METHOD,
      undefined,
      ANALYSIS_PAGE_TIMEOUT_MS,
      expectedRevision
    )
    if (
      !envelope.ok ||
      !isWorkspaceSpaceAnalysis(envelope.result) ||
      !isEnvironmentStillActive(environment)
    ) {
      return null
    }
    return stampAnalysisOwner(envelope.result, hostId)
  } catch {
    return null
  }
}
