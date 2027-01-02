import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { AgentLaunchModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import { workerAccountAgentOf } from '#shared/orchestration/worker-accounts/worker-account-grant'
import type { WorkerStartInput } from '../worker-start-input'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { AccountsSnapshotRuntime } from '../../../../../../orchestration/worker-accounts/worker-account-room'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { workerAccountCandidates } from '../../../../../../orchestration/worker-accounts/worker-account-candidates'
import { workerAccountGrantLaunchEnv } from '../../../../../../orchestration/worker-accounts/worker-account-grant-store'
import { localWorkerAccountPinEnv } from '../../../../../../orchestration/worker-accounts/worker-account-local-pin'
import { pickWorkerAccount } from '../../../../../../orchestration/worker-accounts/worker-account-pick'
import { refuseWhenWorkerFleetOff } from '../../../../../../orchestration/federation/worker-fleet-switch'

type AccountStart = Pick<WorkerStartInput, 'account' | 'accountGrant' | 'agent' | 'terminal'>

/** Enough of the caller to tell a paired coordinator, and which one, from anyone else. */
export type WorkerAccountCaller = { kind?: string; peerRun?: { peer_fingerprint: string } }

/**
 * The account env for this start's launch, or undefined to keep this host's own selection.
 * A coordinator's grant names the login it put here first; `--account` names one saved here.
 */
export async function resolveWorkerAccountLaunchEnv(
  runtime: AccountsSnapshotRuntime & {
    parts: { host: Pick<OrcaRuntimeService['parts']['host'], 'requireStore'> }
  },
  params: AccountStart,
  launchAgent: string | undefined,
  caller?: WorkerAccountCaller
): Promise<Record<string, string> | undefined> {
  if (!params.account && !params.accountGrant) {
    return undefined
  }
  refuseWhenWorkerFleetOff(runtime, '--account')
  if (params.terminal) {
    throw refusal('--account starts a new agent, so it cannot reuse --terminal.')
  }
  const agent = workerAccountAgentOf(launchAgent)
  if (!agent) {
    throw refusal('--account applies to Claude, Claude Agent Teams and Codex workers only.')
  }
  if (params.accountGrant) {
    if (params.accountGrant.agent !== agent) {
      throw refusal(`The account this worker was given is for ${params.accountGrant.agent}.`)
    }
    const peer = caller?.kind === 'peer' ? caller.peerRun?.peer_fingerprint : undefined
    if (!peer) {
      throw refusal('Only the paired Orca coordinating a Run hands its workers a login.')
    }
    return workerAccountGrantLaunchEnv(
      getAppEnvironment().getPath('userData'),
      params.accountGrant,
      peer
    )
  }
  const snapshot = await runtime.parts.host.accounts.getSnapshot()
  const pick = pickWorkerAccount(
    params.account,
    workerAccountCandidates(snapshot, agent, () => false)
  )
  if (pick.kind === 'refused') {
    throw refusal(pick.reason)
  }
  return pick.kind === 'host-default'
    ? undefined
    : localWorkerAccountPinEnv(
        agent,
        pick.accountId,
        runtime.parts.host.requireStore().getSettings()
      )
}

/** A chat worker keeps its host's account; one given its own account runs in a terminal for now. */
export function workerModeForAccount(
  mode: AgentLaunchModeReceipt,
  params: Pick<WorkerStartInput, 'account' | 'accountGrant'>
): AgentLaunchModeReceipt {
  if ((!params.account && !params.accountGrant) || mode.mode !== 'structured') {
    return mode
  }
  return {
    mode: 'terminal',
    preferred: mode.preferred,
    reason: 'launch_account_pinned',
    detail:
      'This worker runs on an account the coordinator gave it, which only a terminal agent takes yet; started a terminal worker.'
  }
}

/** A login grant comes only from the paired Orca coordinating the Run. */
export function refuseAccountGrantFromNonPeer(
  params: Pick<WorkerStartInput, 'account' | 'accountGrant' | 'review'>,
  caller: { kind?: string } | undefined
): void {
  // A paired coordinator names the login it put here, never one of this host's own accounts.
  if (params.account !== undefined && caller?.kind === 'peer') {
    throw new OrchestrationError(
      'invalid_argument',
      "A paired Orca's worker runs on the login it hands over, not on this computer's accounts. No effects were applied.",
      { effectsApplied: false }
    )
  }
  if (
    (params.accountGrant !== undefined || params.review !== undefined) &&
    caller?.kind !== 'peer'
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'Only the paired Orca coordinating a Run hands its workers a login. No effects were applied.',
      { effectsApplied: false }
    )
  }
}

/** A server that does not run its workers as its own takes no login from this Orca. */
export function refuseAccountOnOlderServer(params: Pick<WorkerStartInput, 'account' | 'on'>): void {
  if (params.account) {
    throw new OrchestrationError(
      'capability_unsupported',
      `--account needs a newer Orca on ${params.on}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

function refusal(message: string): OrchestrationError {
  return new OrchestrationError('invalid_argument', `${message} No effects were applied.`, {
    effectsApplied: false
  })
}
