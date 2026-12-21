import { measureUtf8ByteLength } from '../../../../../shared/text/utf8-byte-limits'
import {
  isUnresolvedOwnerHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getOrIssueWorkspaceFileDragToken,
  hasActiveWorkspaceFileDragToken,
  matchesActiveWorkspaceFileDragToken,
  WORKSPACE_FILE_DRAG_TOKEN_MIME
} from './workspace-file-drag-session'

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
