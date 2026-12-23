import type { VisibleSessionRecoveryResult } from './structured-session-chat-tab-reference'

export function emitStructuredSessionRecovery(
  result: VisibleSessionRecoveryResult,
  emit: (
    worktreeIds: Iterable<string>,
    delivery?: 'reconciliation',
    desktopChatOnly?: boolean
  ) => void
): void {
  emit(result.changedWorktrees)
  emit(result.referenceChangedWorktrees, 'reconciliation')
  emit(result.repairedWorktrees, 'reconciliation', true)
}
