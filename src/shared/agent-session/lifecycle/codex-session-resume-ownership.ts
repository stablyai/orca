import type { ExecutionHostId } from '../../execution-host/execution-host'

export type CodexSessionResumeOwner = {
  executionHostId: string
  workspaceId?: string
  paneKey?: string
  ptyId?: string
}

export type CodexSessionResumeOwnership =
  | { kind: 'ready' }
  | { kind: 'existing'; owner: CodexSessionResumeOwner }
  | {
      kind: 'blocked'
      reason: 'busy' | 'external' | 'unknown' | 'release_timeout'
      owner?: CodexSessionResumeOwner
    }

const ERROR_PREFIX = 'codex_session_resume_ownership:'

export class CodexSessionResumeOwnershipError extends Error {
  constructor(readonly ownership: Exclude<CodexSessionResumeOwnership, { kind: 'ready' }>) {
    super(`${ERROR_PREFIX}${JSON.stringify(ownership)}`)
    this.name = 'CodexSessionResumeOwnershipError'
  }
}

export function codexSessionResumeOwnershipOnHost<T extends CodexSessionResumeOwnership>(
  ownership: T,
  executionHostId: ExecutionHostId
): T {
  return ownership.kind === 'ready' || !ownership.owner
    ? ownership
    : { ...ownership, owner: { ...ownership.owner, executionHostId } }
}

export function codexSessionResumeErrorOnHost(
  message: string,
  executionHostId: ExecutionHostId
): string {
  const ownership = codexSessionResumeOwnershipFromError(message)
  return ownership
    ? new CodexSessionResumeOwnershipError(
        codexSessionResumeOwnershipOnHost(ownership, executionHostId)
      ).message
    : message
}

function isOwner(value: unknown): value is CodexSessionResumeOwner {
  return (
    typeof value === 'object' &&
    value !== null &&
    'executionHostId' in value &&
    typeof value.executionHostId === 'string' &&
    (!('workspaceId' in value) || typeof value.workspaceId === 'string') &&
    (!('paneKey' in value) || typeof value.paneKey === 'string') &&
    (!('ptyId' in value) || typeof value.ptyId === 'string')
  )
}

export function isCodexSessionResumeOwnership(
  value: unknown
): value is CodexSessionResumeOwnership {
  if (typeof value !== 'object' || value === null || !('kind' in value)) {
    return false
  }
  if (value.kind === 'ready') {
    return true
  }
  if (value.kind === 'existing') {
    return 'owner' in value && isOwner(value.owner)
  }
  return (
    value.kind === 'blocked' &&
    'reason' in value &&
    (value.reason === 'busy' ||
      value.reason === 'external' ||
      value.reason === 'unknown' ||
      value.reason === 'release_timeout') &&
    (!('owner' in value) || value.owner === undefined || isOwner(value.owner))
  )
}

export function codexSessionResumeOwnershipFromError(
  error: unknown
): Exclude<CodexSessionResumeOwnership, { kind: 'ready' }> | null {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : null
  const offset = message?.indexOf(ERROR_PREFIX) ?? -1
  if (!message || offset < 0) {
    return null
  }
  try {
    const value: unknown = JSON.parse(message.slice(offset + ERROR_PREFIX.length))
    return isCodexSessionResumeOwnership(value) && value.kind !== 'ready' ? value : null
  } catch {
    return null
  }
}
