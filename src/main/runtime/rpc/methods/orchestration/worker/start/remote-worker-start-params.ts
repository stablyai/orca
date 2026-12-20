import { REPO_AGENT_ACCOUNT_FIELDS } from '../../../../../../../shared/agent-accounts/agent-account-pin'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../../../../../shared/agent-session/identity/orca-session-address-prefix'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as SESSION_CODES } from '../../../../../../../shared/orchestration/orchestration-session-caller-codes'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { WorkerStartInput } from './worker-start-input'

/** Refusals for a start on another host (`on`), made before any remote call or local effect. */
export function assertRemoteWorkerStartParams(params: WorkerStartInput): void {
  if (params.on && params.terminal?.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    // Refused here, before any remote call: an Orca session ID names a chat only on its own host.
    throw new OrchestrationError(
      SESSION_CODES.hostBoundary,
      `${params.terminal} names a chat by its Orca session ID, which identifies it only on the host that runs it. Run worker-start on that host. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  // Account ids belong to this computer, and the remote start would drop the pin without saying so.
  if (params.on && REPO_AGENT_ACCOUNT_FIELDS.some((field) => params[field] !== undefined)) {
    throw new OrchestrationError(
      'invalid_argument',
      '--account cannot combine with --on. Set the account on that workspace with orca worktree set --agent <id> --account on that host. No effects were applied.',
      { effectsApplied: false }
    )
  }
}
