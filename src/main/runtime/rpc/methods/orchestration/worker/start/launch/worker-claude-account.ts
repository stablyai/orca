import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  resolveClaudeLaunchAccount,
  type ClaudeLaunchAccountResolution
} from '../../../../../../../claude-accounts/claude-launch-account'

export function resolveWorkerClaudeAccount(
  runtime: OrcaRuntimeService,
  selector: string
): ClaudeLaunchAccountResolution {
  try {
    return resolveClaudeLaunchAccount(runtime.getClaudeAccountsSnapshot(), selector)
  } catch (error) {
    throw new OrchestrationError('invalid_argument', errorMessage(error))
  }
}

/**
 * Refused before the dispatch row exists, so a remote placement never shows up as a failed start.
 * No worktree id means no `--account` or a worktree this start creates, which is checked there.
 */
export async function assertLocalWorktree(
  runtime: {
    showTerminalWorkspaceLaunchScope(selector: string): Promise<{ connectionId?: string | null }>
  },
  worktreeId: string | undefined
): Promise<void> {
  if (!worktreeId) {
    return
  }
  const scope = await runtime.showTerminalWorkspaceLaunchScope(`id:${worktreeId}`)
  if (scope.connectionId) {
    throw new OrchestrationError(
      'invalid_argument',
      '--account runs Claude on this host only and cannot start a worker in an SSH workspace.'
    )
  }
}

// Why: the start would otherwise fail on an `--account` the sender never passed.
export function assertWorkerAccountRemains(
  runtime: Partial<Pick<OrcaRuntimeService, 'getClaudeAccountsSnapshot'>>,
  dispatchId: string,
  options: { account?: string; accountEmail?: string }
): void {
  const accountId = options.account
  if (!accountId) {
    return
  }
  const accounts = runtime.getClaudeAccountsSnapshot?.().accounts
  if (!accounts || accounts.some((a) => a.id === accountId)) {
    return
  }
  throw new OrchestrationError(
    'worker_account_gone',
    `Dispatch ${dispatchId}'s worker ran on Claude account ${options.accountEmail ?? accountId}, which was removed from Orca. Start a new worker with worker-start and choose an account with --account.`,
    { effectsApplied: false }
  )
}
