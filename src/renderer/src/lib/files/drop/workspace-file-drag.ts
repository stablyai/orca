import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import {
  NATIVE_FILE_DROP_MAX_PATH_BYTES,
  NATIVE_FILE_DROP_MAX_PATHS,
  validateNativeFileDropPaths
} from '../../../../../shared/file-import/native-file-drop'
import { measureUtf8ByteLength } from '../../../../../shared/text/utf8-byte-limits'
import { translate } from '@/i18n/i18n'
import {
  isUnresolvedOwnerHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  clearActiveWorkspaceFileDragForTest,
  encodeWorkspaceFilePaths,
  getOrIssueWorkspaceFileDragToken,
  hasActiveWorkspaceFileDragToken,
  hasValidWorkspaceFileDragToken,
  matchesActiveWorkspaceFileDragToken,
  WORKSPACE_FILE_DRAG_TOKEN_MIME,
  WORKSPACE_FILE_PATH_MIME,
  WORKSPACE_FILE_PATHS_MIME,
  writeWorkspaceFileDragPaths
} from './workspace-file-drag-session'

export {
  clearActiveWorkspaceFileDragForTest,
  encodeWorkspaceFilePaths,
  WORKSPACE_FILE_PATH_MIME,
  WORKSPACE_FILE_PATHS_MIME,
  writeWorkspaceFileDragPaths
}

export const WORKSPACE_FILE_DRAG_SOURCE_MIME = 'application/x-orca-workspace-file-source'

const WORKSPACE_FILE_DRAG_SOURCE_MAX_BYTES = 4096

export type WorkspaceFileDragSource = {
  executionHostId: ExecutionHostId
  workspaceId: string
  runtimeEnvironmentId?: string
}

export function isResolvedWorkspaceFileDragExecutionHost(
  executionHostId: ExecutionHostId
): boolean {
  return !isUnresolvedOwnerHostId(executionHostId)
}

export type WorkspaceFileDragRejectionReason = 'paths-too-large' | 'too-many-paths'

export type WorkspaceFileDragPathsReadResult =
  | {
      byteLength: number
      pathCount: number
      originalPathCount?: number
      paths: string[]
      status: 'accepted'
    }
  | {
      byteLength: number
      pathCount: number
      reason: WorkspaceFileDragRejectionReason
      status: 'rejected'
    }

type NormalizedWorkspaceFilePath = {
  normalizedPath: string
  path: string
}

type WorkspaceFilePathDecodeResult =
  | { pathCount: number; paths: string[]; status: 'accepted' }
  | { pathCount: number; reason: 'too-many-paths'; status: 'rejected' }

export function writeWorkspaceFileDragSource(
  dataTransfer: Pick<DataTransfer, 'setData'>,
  source: WorkspaceFileDragSource
): void {
  const token = getOrIssueWorkspaceFileDragToken()
  dataTransfer.setData(WORKSPACE_FILE_DRAG_TOKEN_MIME, token)
  dataTransfer.setData(
    WORKSPACE_FILE_DRAG_SOURCE_MIME,
    JSON.stringify({ ...source, version: 1, token })
  )
}

/** Stamp only when both halves resolve: an unstamped drag fails closed at the
 *  composer, which is the right answer for an owner we could not name. */
export function writeWorkspaceFileDragSourceIfResolved(
  dataTransfer: Pick<DataTransfer, 'setData'>,
  workspaceId: string | null | undefined,
  executionHostId: ExecutionHostId | null | undefined,
  runtimeEnvironmentId?: string | null
): void {
  if (
    !workspaceId ||
    !executionHostId ||
    !isResolvedWorkspaceFileDragExecutionHost(executionHostId)
  ) {
    return
  }
  writeWorkspaceFileDragSource(dataTransfer, {
    executionHostId,
    workspaceId,
    ...(runtimeEnvironmentId ? { runtimeEnvironmentId } : {})
  })
}

export function readWorkspaceFileDragSource(
  dataTransfer: Pick<DataTransfer, 'getData'>
): WorkspaceFileDragSource | null {
  if (!hasActiveWorkspaceFileDragToken()) {
    return null
  }
  const data = dataTransfer.getData(WORKSPACE_FILE_DRAG_SOURCE_MIME)
  if (!data) {
    return null
  }
  if (
    measureUtf8ByteLength(data, {
      stopAfterBytes: WORKSPACE_FILE_DRAG_SOURCE_MAX_BYTES
    }).exceededLimit
  ) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(data)
    if (!parsed || typeof parsed !== 'object') {
      return null
    }
    const token = 'token' in parsed ? parsed.token : null
    if (!matchesActiveWorkspaceFileDragToken(token)) {
      return null
    }
    const executionHostValue = 'executionHostId' in parsed ? parsed.executionHostId : null
    const executionHostId =
      typeof executionHostValue === 'string' ? normalizeExecutionHostId(executionHostValue) : null
    const workspaceValue = 'workspaceId' in parsed ? parsed.workspaceId : null
    const workspaceId = typeof workspaceValue === 'string' ? workspaceValue.trim() : ''
    const version = 'version' in parsed ? parsed.version : null
    if (version !== 1 || !executionHostId || !workspaceId) {
      return null
    }
    if ('runtimeEnvironmentId' in parsed) {
      if (typeof parsed.runtimeEnvironmentId !== 'string' || !parsed.runtimeEnvironmentId.trim()) {
        return null
      }
      return { executionHostId, workspaceId, runtimeEnvironmentId: parsed.runtimeEnvironmentId }
    }
    return { executionHostId, workspaceId }
  } catch {
    return null
  }
}

export function hasWorkspaceFileDragType(dataTransfer: Pick<DataTransfer, 'types'>): boolean {
  if (!hasActiveWorkspaceFileDragToken()) {
    return false
  }
  return (
    dataTransfer.types.includes(WORKSPACE_FILE_PATH_MIME) ||
    dataTransfer.types.includes(WORKSPACE_FILE_PATHS_MIME)
  )
}

export function decodeWorkspaceFilePaths(data: string): string[] {
  const result = decodeWorkspaceFilePathPayload(data)
  return result.status === 'accepted' ? result.paths : []
}

function decodeWorkspaceFilePathPayload(
  data: string,
  options: { maxPaths?: number } = {}
): WorkspaceFilePathDecodeResult {
  if (!data) {
    return { pathCount: 0, paths: [], status: 'accepted' }
  }
  try {
    const parsed: unknown = JSON.parse(data)
    if (Array.isArray(parsed)) {
      return collectDecodedWorkspaceFilePaths(parsed, options.maxPaths)
    }
  } catch {
    // Plain path string from legacy single-file drags.
  }
  if (options.maxPaths !== undefined && options.maxPaths < 1) {
    return { pathCount: 1, reason: 'too-many-paths', status: 'rejected' }
  }
  return { pathCount: 1, paths: [data], status: 'accepted' }
}

function collectDecodedWorkspaceFilePaths(
  values: readonly unknown[],
  maxPaths: number | undefined
): WorkspaceFilePathDecodeResult {
  const paths: string[] = []
  let pathCount = 0
  for (const value of values) {
    if (typeof value !== 'string') {
      continue
    }
    pathCount += 1
    if (maxPaths === undefined || pathCount <= maxPaths) {
      paths.push(value)
    }
  }
  if (maxPaths !== undefined && pathCount > maxPaths) {
    return { pathCount, reason: 'too-many-paths', status: 'rejected' }
  }
  return { pathCount, paths, status: 'accepted' }
}

function isNormalizedRuntimePathInsideOrEqual(rootPath: string, candidatePath: string): boolean {
  if (candidatePath === rootPath) {
    return true
  }
  const rootWithBoundary =
    rootPath === '/' || /^[a-z]:\/$/i.test(rootPath) ? rootPath : `${rootPath.replace(/\/+$/, '')}/`
  return candidatePath.startsWith(rootWithBoundary)
}

function getUniqueWorkspaceFilePathEntries(
  paths: readonly string[]
): NormalizedWorkspaceFilePath[] {
  const uniquePaths: NormalizedWorkspaceFilePath[] = []
  const seenNormalizedPaths = new Set<string>()
  for (const path of paths) {
    if (!path) {
      continue
    }
    const normalizedPath = normalizeRuntimePathForComparison(path)
    if (!seenNormalizedPaths.has(normalizedPath)) {
      seenNormalizedPaths.add(normalizedPath)
      uniquePaths.push({ normalizedPath, path })
    }
  }
  return uniquePaths
}

function getTopLevelWorkspaceFilePaths(paths: readonly string[]): string[] {
  const uniquePaths = getUniqueWorkspaceFilePathEntries(paths)

  // Moving a selected folder includes descendants; extra child moves race paths already removed.
  return uniquePaths
    .filter(
      (pathEntry) =>
        !uniquePaths.some(
          (candidateRoot) =>
            candidateRoot.normalizedPath !== pathEntry.normalizedPath &&
            isNormalizedRuntimePathInsideOrEqual(
              candidateRoot.normalizedPath,
              pathEntry.normalizedPath
            )
        )
    )
    .map((pathEntry) => pathEntry.path)
}

export function readWorkspaceFileDragPaths(
  dataTransfer: Pick<DataTransfer, 'getData'>,
  options: {
    maxPathBytes?: number
    maxPaths?: number
    collapseDescendantsForMove?: boolean
    includeOriginalPathCount?: boolean
  } = {}
): WorkspaceFileDragPathsReadResult {
  if (!hasValidWorkspaceFileDragToken(dataTransfer)) {
    return { byteLength: 0, pathCount: 0, paths: [], status: 'accepted' }
  }
  const maxPathBytes = options.maxPathBytes ?? NATIVE_FILE_DROP_MAX_PATH_BYTES
  const maxPaths = options.maxPaths ?? NATIVE_FILE_DROP_MAX_PATHS
  const multiPathData = dataTransfer.getData(WORKSPACE_FILE_PATHS_MIME)
  const data = multiPathData || dataTransfer.getData(WORKSPACE_FILE_PATH_MIME)
  if (!data) {
    return { byteLength: 0, pathCount: 0, paths: [], status: 'accepted' }
  }

  const rawMeasurement = measureUtf8ByteLength(data, { stopAfterBytes: maxPathBytes })
  if (rawMeasurement.exceededLimit) {
    return {
      byteLength: rawMeasurement.byteLength,
      pathCount: 0,
      reason: 'paths-too-large',
      status: 'rejected'
    }
  }

  const decodedPathResult = decodeWorkspaceFilePathPayload(data, { maxPaths })
  if (decodedPathResult.status === 'rejected') {
    return {
      byteLength: 0,
      pathCount: decodedPathResult.pathCount,
      reason: decodedPathResult.reason,
      status: 'rejected'
    }
  }

  const decodedPaths = decodedPathResult.paths
  const validation = validateNativeFileDropPaths(decodedPaths, { maxPathBytes, maxPaths })
  if (validation.status === 'rejected') {
    return {
      byteLength: validation.byteLength,
      pathCount: validation.pathCount,
      reason: validation.reason,
      status: 'rejected'
    }
  }

  const paths =
    options.collapseDescendantsForMove === false
      ? getUniqueWorkspaceFilePathEntries(decodedPaths).map((entry) => entry.path)
      : getTopLevelWorkspaceFilePaths(decodedPaths)
  return {
    byteLength: validation.byteLength,
    pathCount: paths.length,
    ...(options.includeOriginalPathCount ? { originalPathCount: decodedPathResult.pathCount } : {}),
    paths,
    status: 'accepted'
  }
}

export function getWorkspaceFileDragPaths(dataTransfer: Pick<DataTransfer, 'getData'>): string[] {
  const result = readWorkspaceFileDragPaths(dataTransfer)
  return result.status === 'accepted' ? result.paths : []
}

export function getWorkspaceFileDragRejectionMessage(
  reason: WorkspaceFileDragRejectionReason
): string {
  if (reason === 'too-many-paths') {
    return translate('components.toastFallbacks.dropTooManyPaths', 'Drop contains too many paths.')
  }
  return translate('components.toastFallbacks.dropPathsTooLarge', 'Drop path list is too large.')
}
