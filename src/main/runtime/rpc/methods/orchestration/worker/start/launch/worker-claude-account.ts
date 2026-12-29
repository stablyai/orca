import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { RuntimeAccountController } from '../../../../../../agent-session/environment/runtime-account-controller'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  resolveClaudeLaunchAccount,
  type ClaudeLaunchAccountResolution
} from '../../../../../../../claude-accounts/claude-launch-account'
import {
  parseRecordedWorkerLaunchOptions,
  type RecordedWorkerLaunchOptions
} from './recorded-worker-launch-options'

export function resolveWorkerClaudeAccount(
  runtime: OrcaRuntimeService,
  selector: string
): ClaudeLaunchAccountResolution {
  try {
    return resolveClaudeLaunchAccount(
      runtime.parts.host.accounts.getClaudeAccountsSnapshot(),
      selector
    )
  } catch (error) {
    throw new OrchestrationError('invalid_argument', errorMessage(error))
  }
}

/**
 * Refused before the dispatch row exists, so a remote placement never shows up as a failed start.
 * No worktree id means no `--account` or a worktree this start creates, which is checked there.
 */
export async function assertLocalWorktree(
  catalog: {
    showTerminalWorkspaceLaunchScope(selector: string): Promise<{ connectionId?: string | null }>
  },
  worktreeId: string | undefined
): Promise<void> {
  if (!worktreeId) {
    return
  }
  const scope = await catalog.showTerminalWorkspaceLaunchScope(`id:${worktreeId}`)
  if (scope.connectionId) {
    throw new OrchestrationError(
      'invalid_argument',
      '--account runs Claude on this host only and cannot start a worker in an SSH workspace.'
    )
  }
}

export type ClaudeAccountsRuntime = {
  parts: { host: { accounts: Pick<RuntimeAccountController, 'getClaudeAccountsSnapshot'> } }
}

// Why: the start would otherwise fail on an `--account` the sender never passed.
export function assertWorkerAccountRemains(
  runtime: ClaudeAccountsRuntime,
  dispatchId: string,
  options: { account?: string; accountEmail?: string }
): void {
  const accountId = options.account
  if (!accountId) {
    return
  }
  const accounts = runtime.parts.host.accounts.getClaudeAccountsSnapshot().accounts
  if (accounts.some((a) => a.id === accountId)) {
    return
  }
  throw new OrchestrationError(
    'worker_account_gone',
    `Dispatch ${dispatchId}'s worker ran on Claude account ${options.accountEmail ?? accountId}, which was removed from Orca. Start a new worker with worker-start and choose an account with --account.`,
    { effectsApplied: false }
  )
}

/** The `--account` a retry keeps; a follow-up into a live terminal recorded none, so its origin's counts. */
export function retriedWorkerAccount(
  runtime: ClaudeAccountsRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  agent: string,
  launcher: string | undefined
): string | undefined {
  if (launcher !== 'claude') {
    return undefined
  }
  const origin = launchedWorkerOptions(db, dispatchId)
  if (!origin.account) {
    return undefined
  }
  if (agent !== 'claude') {
    throw new OrchestrationError(
      'invalid_argument',
      `Dispatch ${dispatchId}'s worker ran on Claude account ${origin.accountEmail ?? origin.account}, which only --agent claude can keep. Retry with --agent claude, or start a new worker with worker-start.`,
      { effectsApplied: false }
    )
  }
  assertWorkerAccountRemains(runtime, dispatchId, origin)
  return origin.account
}

function launchedWorkerOptions(
  db: OrchestrationDb,
  dispatchId: string
): RecordedWorkerLaunchOptions {
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const options = worker ? parseRecordedWorkerLaunchOptions(worker.start_options) : {}
  const earlier = db.dispatches.getDispatchContextById(dispatchId)?.follow_up_of_dispatch_id
  return options.agent || !earlier ? options : launchedWorkerOptions(db, earlier)
}
