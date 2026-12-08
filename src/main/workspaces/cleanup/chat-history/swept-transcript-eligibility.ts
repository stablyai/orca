import type {
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { isAiVaultDeletableAgent } from '../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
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

export function classifySession(
  session: SweptSession,
  now: number
): 'sweepable' | 'idleGrace' | 'outOfScope' | 'unsupportedAgent' {
  if (
    normalizeExecutionHostId(session.executionHostId) !== LOCAL_EXECUTION_HOST_ID ||
    // Probing a WSL-backed transcript or workspace can boot its distro.
    isWslBackedPath(session.filePath) ||
    (session.cwd && isWslBackedPath(session.cwd))
  ) {
    return 'outOfScope'
  }
  if (!isAiVaultDeletableAgent(session.agent)) {
    return 'unsupportedAgent'
  }
  const modifiedAt = Date.parse(session.modifiedAt)
  return !Number.isFinite(modifiedAt) || now - modifiedAt < WORKSPACE_CLEANUP_RULE_GRACE_MS
    ? 'idleGrace'
    : 'sweepable'
}
