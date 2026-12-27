import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceAnalysisHeader,
  WorkspaceSpaceAnalysisPage,
  WorkspaceSpaceAnalysisPageResponse,
  WorkspaceSpaceAnalyzeResult,
  WorkspaceSpaceAnalyzeStreamFrame,
  WorkspaceSpaceRepoSummary,
  WorkspaceSpaceScanProgress,
  WorkspaceSpaceWorktree
} from '../../../../../shared/workspace-disk-space/workspace-space-types'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

function isWorkspaceSpaceItem(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.name === 'string' &&
    typeof value.path === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.sizeBytes === 'number'
  )
}

function isWorkspaceSpaceRepoSummary(value: unknown): value is WorkspaceSpaceRepoSummary {
  return (
    isPlainRecord(value) &&
    typeof value.repoId === 'string' &&
    isOptionalString(value.executionHostId) &&
    typeof value.displayName === 'string' &&
    typeof value.path === 'string' &&
    typeof value.isRemote === 'boolean' &&
    typeof value.worktreeCount === 'number' &&
    typeof value.scannedWorktreeCount === 'number' &&
    typeof value.unavailableWorktreeCount === 'number' &&
    typeof value.totalSizeBytes === 'number' &&
    typeof value.reclaimableBytes === 'number' &&
    (value.error === null || typeof value.error === 'string')
  )
}

function isWorkspaceSpaceWorktree(value: unknown): value is WorkspaceSpaceWorktree {
  return (
    isPlainRecord(value) &&
    typeof value.worktreeId === 'string' &&
    typeof value.repoId === 'string' &&
    isOptionalString(value.executionHostId) &&
    typeof value.repoDisplayName === 'string' &&
    typeof value.repoPath === 'string' &&
    typeof value.displayName === 'string' &&
    typeof value.path === 'string' &&
    typeof value.branch === 'string' &&
    typeof value.isMainWorktree === 'boolean' &&
    (value.isFolder === undefined || typeof value.isFolder === 'boolean') &&
    typeof value.isRemote === 'boolean' &&
    typeof value.isSparse === 'boolean' &&
    typeof value.canDelete === 'boolean' &&
    typeof value.lastActivityAt === 'number' &&
    typeof value.status === 'string' &&
    (value.error === null || typeof value.error === 'string') &&
    typeof value.scannedAt === 'number' &&
    typeof value.sizeBytes === 'number' &&
    typeof value.reclaimableBytes === 'number' &&
    typeof value.skippedEntryCount === 'number' &&
    Array.isArray(value.topLevelItems) &&
    value.topLevelItems.every(isWorkspaceSpaceItem) &&
    typeof value.omittedTopLevelItemCount === 'number' &&
    typeof value.omittedTopLevelSizeBytes === 'number'
  )
}

function isWorkspaceSpaceMeasurement(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.worktreeId === 'string' &&
    isOptionalString(value.executionHostId) &&
    typeof value.status === 'string' &&
    typeof value.sizeBytes === 'number'
  )
}

function hasWorkspaceSpaceAnalysisHeaderFields(value: Record<string, unknown>): boolean {
  return (
    typeof value.scannedAt === 'number' &&
    typeof value.totalSizeBytes === 'number' &&
    typeof value.reclaimableBytes === 'number' &&
    typeof value.worktreeCount === 'number' &&
    typeof value.scannedWorktreeCount === 'number' &&
    typeof value.unavailableWorktreeCount === 'number'
  )
}

function isWorkspaceSpaceAnalysisHeader(value: unknown): value is WorkspaceSpaceAnalysisHeader {
  return (
    isPlainRecord(value) &&
    hasWorkspaceSpaceAnalysisHeaderFields(value) &&
    typeof value.repoCount === 'number'
  )
}

export function isWorkspaceSpaceAnalysis(value: unknown): value is WorkspaceSpaceAnalysis {
  return (
    isPlainRecord(value) &&
    hasWorkspaceSpaceAnalysisHeaderFields(value) &&
    Array.isArray(value.repos) &&
    value.repos.every(isWorkspaceSpaceRepoSummary) &&
    Array.isArray(value.worktrees) &&
    value.worktrees.every(isWorkspaceSpaceWorktree)
  )
}

export function isWorkspaceSpaceAnalyzeResult(
  value: unknown
): value is WorkspaceSpaceAnalyzeResult {
  if (!isPlainRecord(value) || typeof value.ok !== 'boolean') {
    return false
  }
  return value.ok ? isWorkspaceSpaceAnalysis(value.analysis) : value.cancelled === true
}

function isWorkspaceSpaceScanProgress(value: unknown): value is WorkspaceSpaceScanProgress {
  return (
    isPlainRecord(value) &&
    typeof value.scanId === 'string' &&
    (value.state === 'running' || value.state === 'cancelling') &&
    typeof value.startedAt === 'number' &&
    typeof value.updatedAt === 'number' &&
    typeof value.totalRepoCount === 'number' &&
    typeof value.scannedRepoCount === 'number' &&
    typeof value.scannedWorktreeCount === 'number' &&
    typeof value.totalWorktreeCount === 'number' &&
    (value.currentRepoDisplayName === null || typeof value.currentRepoDisplayName === 'string') &&
    (value.completedMeasurements === undefined ||
      (Array.isArray(value.completedMeasurements) &&
        value.completedMeasurements.every(isWorkspaceSpaceMeasurement)))
  )
}

export type ParsedAnalyzeStreamFrame = WorkspaceSpaceAnalyzeStreamFrame | { kind: 'invalid-result' }

export function readAnalyzeStreamFrame(value: unknown): ParsedAnalyzeStreamFrame | null {
  if (!isPlainRecord(value)) {
    return null
  }
  if (value.kind === 'progress' && isWorkspaceSpaceScanProgress(value.progress)) {
    return { kind: 'progress', progress: value.progress }
  }
  if (value.kind === 'result') {
    return isWorkspaceSpaceAnalyzeResult(value.result)
      ? { kind: 'result', result: value.result }
      : { kind: 'invalid-result' }
  }
  if (value.kind === 'result-ready') {
    return typeof value.analysisId === 'string' && value.analysisId.length > 0
      ? { kind: 'result-ready', analysisId: value.analysisId }
      : { kind: 'invalid-result' }
  }
  return null
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isWorkspaceSpaceAnalysisPage(value: unknown): value is WorkspaceSpaceAnalysisPage {
  return (
    isPlainRecord(value) &&
    typeof value.analysisId === 'string' &&
    value.analysisId.length > 0 &&
    isWorkspaceSpaceAnalysisHeader(value.header) &&
    Array.isArray(value.repos) &&
    value.repos.every(isWorkspaceSpaceRepoSummary) &&
    Array.isArray(value.worktrees) &&
    value.worktrees.every(isWorkspaceSpaceWorktree) &&
    isNonNegativeInt(value.nextRepoOffset) &&
    isNonNegativeInt(value.nextWorktreeOffset) &&
    typeof value.done === 'boolean'
  )
}

export function readAnalysisPageResponse(
  value: unknown
): WorkspaceSpaceAnalysisPageResponse | null {
  if (!isPlainRecord(value) || typeof value.empty !== 'boolean') {
    return null
  }
  if (value.empty) {
    return { empty: true }
  }
  return isWorkspaceSpaceAnalysisPage(value.page) ? { empty: false, page: value.page } : null
}

export type PagedAnalysisAssembler = {
  push: (
    page: WorkspaceSpaceAnalysisPage
  ) =>
    | { done: false; analysisId: string; nextRepoOffset: number; nextWorktreeOffset: number }
    | { done: true; analysis: WorkspaceSpaceAnalysis }
    | { error: true }
}

export function createPagedAnalysisAssembler(): PagedAnalysisAssembler {
  let analysisId: string | null = null
  let header: WorkspaceSpaceAnalysisHeader | null = null
  const repos: WorkspaceSpaceRepoSummary[] = []
  const worktrees: WorkspaceSpaceWorktree[] = []
  return {
    push(page) {
      if (header === null) {
        analysisId = page.analysisId
        header = page.header
      } else if (
        page.analysisId !== analysisId ||
        page.header.scannedAt !== header.scannedAt ||
        page.header.repoCount !== header.repoCount ||
        page.header.worktreeCount !== header.worktreeCount
      ) {
        return { error: true }
      }
      if (
        repos.length + page.repos.length !== page.nextRepoOffset ||
        worktrees.length + page.worktrees.length !== page.nextWorktreeOffset
      ) {
        return { error: true }
      }
      if (!page.done && page.repos.length === 0 && page.worktrees.length === 0) {
        return { error: true }
      }
      repos.push(...page.repos)
      worktrees.push(...page.worktrees)
      if (!page.done) {
        return {
          done: false,
          analysisId: page.analysisId,
          nextRepoOffset: page.nextRepoOffset,
          nextWorktreeOffset: page.nextWorktreeOffset
        }
      }
      if (repos.length !== header.repoCount || worktrees.length !== header.worktreeCount) {
        return { error: true }
      }
      const { repoCount: _repoCount, ...summary } = header
      return { done: true, analysis: { ...summary, repos, worktrees } }
    }
  }
}

/** Stamps the paired `runtime:<id>` owner to match `withRuntimeRepoOwner` and `web-workspace-cleanup-api`. */
export function stampAnalysisOwner(
  analysis: WorkspaceSpaceAnalysis,
  hostId: ExecutionHostId
): WorkspaceSpaceAnalysis {
  return {
    ...analysis,
    repos: analysis.repos.map((repo) => ({ ...repo, executionHostId: hostId, isRemote: true })),
    worktrees: analysis.worktrees.map((worktree) => ({
      ...worktree,
      executionHostId: hostId,
      isRemote: true
    }))
  }
}

export function stampAnalyzeResultOwner(
  result: WorkspaceSpaceAnalyzeResult,
  hostId: ExecutionHostId
): WorkspaceSpaceAnalyzeResult {
  return result.ok ? { ok: true, analysis: stampAnalysisOwner(result.analysis, hostId) } : result
}

export function stampProgressOwner(
  progress: WorkspaceSpaceScanProgress,
  hostId: ExecutionHostId
): WorkspaceSpaceScanProgress {
  return progress.completedMeasurements
    ? {
        ...progress,
        completedMeasurements: progress.completedMeasurements.map((row) => ({
          ...row,
          executionHostId: hostId
        }))
      }
    : progress
}

export function toAnalyzeError(error: unknown): Error {
  if (error instanceof Error) {
    return error
  }
  if (isPlainRecord(error) && typeof error.message === 'string' && error.message.length > 0) {
    return new Error(error.message)
  }
  return new Error(String(error))
}
