import type {
  AiVaultAgent,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'

export type SweptSession = Pick<
  AiVaultSession,
  'agent' | 'filePath' | 'cwd' | 'modifiedAt' | 'executionHostId'
>

const SWEPT_AGENTS: ReadonlySet<AiVaultAgent> = new Set(['claude', 'codex'])

/** Whether the chat-history sweep may take a transcript, keeps it for its idle grace, or skips it. */
export function classifySession(
  session: SweptSession,
  now: number
): 'sweepable' | 'idleGrace' | 'ignored' {
  if (
    normalizeExecutionHostId(session.executionHostId) !== LOCAL_EXECUTION_HOST_ID ||
    !SWEPT_AGENTS.has(session.agent) ||
    // A transcript on a WSL path (UNC or a drive mapped there) is read only by a user's act.
    isWslBackedPath(session.filePath)
  ) {
    return 'ignored'
  }
  const modifiedAt = Date.parse(session.modifiedAt)
  return !Number.isFinite(modifiedAt) || now - modifiedAt < WORKSPACE_CLEANUP_RULE_GRACE_MS
    ? 'idleGrace'
    : 'sweepable'
}
