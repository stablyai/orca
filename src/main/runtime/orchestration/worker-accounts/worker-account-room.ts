import type { AccountsSnapshot } from '../../agent-session/environment/runtime-account-services'
import type { RuntimeAccountController } from '../../agent-session/environment/runtime-account-controller'
import {
  WORKER_ACCOUNT_SELECTED,
  WORKER_ACCOUNT_SPREAD,
  type WorkerAccountAgent
} from '#shared/orchestration/worker-accounts/worker-account-grant'
import type { FleetWorkerAccountName } from '#shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { workerAccountCandidates } from './worker-account-candidates'
import { pickWorkerAccount } from './worker-account-pick'

/** What reads this host's saved accounts: the runtime's account controller. */
export type AccountsSnapshotRuntime = {
  parts: { host: { accounts: Pick<RuntimeAccountController, 'getSnapshot'> } }
}

// The last accounts read here, for what must answer without waiting on one (a mail import).
let remembered: AccountsSnapshot | null = null

export function rememberWorkerAccountsSnapshot(snapshot: AccountsSnapshot): AccountsSnapshot {
  remembered = snapshot
  return snapshot
}

/** An account as people see it: the name they gave it, else its place in the list; never its email. */
export function workerAccountName(
  snapshot: AccountsSnapshot,
  agent: WorkerAccountAgent,
  accountId: string | null
): FleetWorkerAccountName {
  if (accountId === null) {
    return { accountId: null, name: null, ordinal: null }
  }
  const accounts: { id: string; displayName?: string }[] = snapshot[agent].accounts
  const index = accounts.findIndex((account) => account.id === accountId)
  return {
    accountId,
    name: accounts[index]?.displayName?.trim() || null,
    ordinal: index !== -1 ? index + 1 : null
  }
}

/** The coordinator's selected account for `agent` now; null is System default. */
export function selectedWorkerAccountId(
  snapshot: AccountsSnapshot,
  agent: WorkerAccountAgent
): string | null | undefined {
  const pick = pickWorkerAccount(
    WORKER_ACCOUNT_SELECTED,
    workerAccountCandidates(snapshot, agent, () => false)
  )
  return pick.kind === 'account' ? pick.accountId : pick.kind === 'host-default' ? null : undefined
}

/** Another saved account with usage left, when `accountId` hit its limit; null when none has room. */
export function otherWorkerAccountWithRoom(
  snapshot: AccountsSnapshot,
  agent: WorkerAccountAgent,
  accountId: string | null
): FleetWorkerAccountName | null {
  const others = workerAccountCandidates(snapshot, agent, () => false).filter(
    (candidate) => candidate.accountId !== accountId
  )
  const pick = pickWorkerAccount(WORKER_ACCOUNT_SPREAD, others)
  return pick.kind === 'account' && pick.exhaustedUntil === undefined
    ? workerAccountName(snapshot, agent, pick.accountId)
    : null
}

function accountWords(name: FleetWorkerAccountName): string {
  return name.name ?? (name.ordinal !== null ? `account ${name.ordinal}` : 'System default')
}

/** For a remote worker's usage-limit report: the one account it could continue on, when this
 *  coordinator lent it an account and another saved one has room. Null otherwise. */
export function usageLimitContinueOnLine(payload: string | null | undefined): string | null {
  const snapshot = remembered
  let facts: unknown
  try {
    facts = payload ? JSON.parse(payload) : null
  } catch {
    return null
  }
  if (
    !snapshot ||
    typeof facts !== 'object' ||
    facts === null ||
    !('failureKind' in facts) ||
    facts.failureKind !== 'usageLimitReached' ||
    !('dispatchId' in facts) ||
    typeof facts.dispatchId !== 'string' ||
    !('account' in facts) ||
    typeof facts.account !== 'object' ||
    facts.account === null ||
    !('agent' in facts.account) ||
    !('accountId' in facts.account) ||
    typeof facts.account.accountId !== 'string'
  ) {
    return null
  }
  const agent = facts.account.agent
  if (agent !== 'claude' && agent !== 'codex') {
    return null
  }
  const used = facts.account.accountId === 'system' ? null : facts.account.accountId
  const other = otherWorkerAccountWithRoom(snapshot, agent, used)
  if (!other?.accountId) {
    return null
  }
  const words = accountWords(other)
  return `Its account is at its limit and your ${agent} ${words} has room. A person can resume this conversation there with "Continue on ${words}" on the worker's Fleet row (desktop or phone); or stop it and retry the task with \`--account ${other.accountId}\`.`
}
