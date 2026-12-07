import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { nextAgentSessionFence } from '../../../../shared/agent-session/lifecycle/leases/agent-session-next-fence'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  decodePersistedAgentSessionProviderHandleChain,
  type StructuredAgentId
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  MAX_PROVIDER_SWITCH_DIVIDERS,
  type AgentSessionProviderHandoff,
  type AgentSessionProviderSwitchDivider
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { withoutAgentSessionInstructionsKey } from './agent-session-instructions-receipt'

export type AgentSessionProviderSwitchCommit = {
  provider: StructuredAgentId
  accountHome: AgentSessionAccountHome
  options?: Record<string, string>
  permissionMode?: string
  handoff?: AgentSessionProviderHandoff
  /** Restore the original provider's native handle chain when switching back before sending. */
  restorePrevious?: boolean
  /** Operation ID for the fresh provider context boundary minted on a non-restore switch. */
  switchBoundaryOperationId?: string
  /** Divider to record or update atomically alongside this switch commit. */
  divider?: AgentSessionProviderSwitchDivider
  /** Unaccepted divider to remove atomically when switching back before acceptance. */
  retractDividerId?: string
  now: number
}

/** True when a prior switch handoff has not been superseded by an intervening `/clear` (e.g. on an older build). */
export function isProviderHandoffBoundaryIntact(
  record: Pick<AgentSessionRecord, 'providerContextBoundary' | 'providerHandoff'>
): boolean {
  const handoff = record.providerHandoff
  if (!handoff) {
    return false
  }
  const boundary = record.providerContextBoundary
  if (handoff.switchBoundaryOperationId) {
    return boundary?.operationId === handoff.switchBoundaryOperationId
  }
  return !(boundary && boundary.clearedAt > handoff.switchedAt)
}

export function canRestorePreviousProviderHandleChain(
  record: Pick<
    AgentSessionRecord,
    'providerContextBoundary' | 'providerHandoff' | 'providerHandleChain'
  >,
  targetProvider: StructuredAgentId,
  targetAccountHome: AgentSessionAccountHome
): boolean {
  const handoff = record.providerHandoff
  if (
    !handoff ||
    handoff.fromProvider !== targetProvider ||
    handoff.previousHandleChain === undefined ||
    record.providerHandleChain.length > 0 ||
    !isProviderHandoffBoundaryIntact(record)
  ) {
    return false
  }
  return (
    !handoff.previousAccountHome ||
    agentSessionAccountHomesEqual(handoff.previousAccountHome, targetAccountHome)
  )
}

function nextSwitchDividers(
  existing: readonly AgentSessionProviderSwitchDivider[] | undefined,
  commit: Pick<AgentSessionProviderSwitchCommit, 'divider' | 'retractDividerId'>
): AgentSessionProviderSwitchDivider[] | undefined {
  if (commit.retractDividerId) {
    const filtered = existing?.filter((entry) => entry.id !== commit.retractDividerId)
    return filtered && filtered.length > 0 ? filtered : undefined
  }
  if (!commit.divider) {
    return existing && existing.length > 0 ? [...existing] : undefined
  }
  const current = existing ?? []
  const index = current.findIndex((entry) => entry.id === commit.divider!.id)
  if (index !== -1) {
    const updated = [...current]
    updated[index] = commit.divider
    return updated
  }
  const appended = [...current, commit.divider]
  return appended.length > MAX_PROVIDER_SWITCH_DIVIDERS
    ? appended.slice(appended.length - MAX_PROVIDER_SWITCH_DIVIDERS)
    : appended
}

/** Commits a harness switch once no live provider process owns the record. */
export function commitAgentSessionProviderSwitch(
  record: AgentSessionRecord,
  commit: AgentSessionProviderSwitchCommit
): AgentSessionRecord {
  if (record.lease.ownerProcess !== null || record.lease.claimStatus !== 'released') {
    throw agentSessionRefusalError('agent_session_ownership_unknown', { reason: 'leaseMoved' })
  }
  const {
    providerHandoff: previousHandoff,
    providerContextBoundary: _previousBoundary,
    providerSwitchDividers: previousDividers,
    launchedAccount: _launchedAccount,
    acquiredAccount: _acquiredAccount,
    launchArgs: _launchArgs,
    options: _previousOptions,
    permissionMode: _previousPermissionMode,
    ...kept
  } = withoutAgentSessionInstructionsKey(record)
  const cleanOptions =
    commit.options && Object.keys(commit.options).length > 0 ? { ...commit.options } : undefined
  const nextFence = nextAgentSessionFence(record.lease)
  const nextLease = { ...record.lease, runtimeFence: nextFence, provenHandleLinkId: null }
  const dividers = nextSwitchDividers(previousDividers, commit)
  if (
    commit.restorePrevious &&
    previousHandoff &&
    canRestorePreviousProviderHandleChain(record, commit.provider, commit.accountHome)
  ) {
    const restoredChain = previousHandoff.previousHandleChain
      ? (decodePersistedAgentSessionProviderHandleChain(previousHandoff.previousHandleChain) ?? [])
      : []
    const restoredBoundary = previousHandoff.previousContextBoundary
    return {
      ...kept,
      providerSwitchedAtFence: nextFence,
      provider: commit.provider,
      accountHome: commit.accountHome,
      providerHandleChain: restoredChain,
      ...(restoredBoundary ? { providerContextBoundary: restoredBoundary } : {}),
      ...(dividers ? { providerSwitchDividers: dividers } : {}),
      lease: nextLease,
      ...(cleanOptions ? { options: cleanOptions } : {}),
      ...(commit.permissionMode ? { permissionMode: commit.permissionMode } : {}),
      updatedAt: commit.now
    }
  }
  // Fresh boundary so switching back to a deterministic-ID provider (e.g. Claude) never collides.
  const nextBoundary = {
    operationId: commit.switchBoundaryOperationId ?? `switch:${commit.now}:${commit.provider}`,
    afterFence: nextFence,
    clearedAt: commit.now
  }
  return {
    ...kept,
    providerSwitchedAtFence: nextFence,
    provider: commit.provider,
    accountHome: commit.accountHome,
    providerHandleChain: [],
    providerContextBoundary: nextBoundary,
    ...(dividers ? { providerSwitchDividers: dividers } : {}),
    lease: nextLease,
    ...(cleanOptions ? { options: cleanOptions } : {}),
    ...(commit.permissionMode ? { permissionMode: commit.permissionMode } : {}),
    ...(commit.handoff ? { providerHandoff: commit.handoff } : {}),
    updatedAt: commit.now
  }
}

export function clearAgentSessionProviderHandoff(
  record: AgentSessionRecord,
  now: number
): AgentSessionRecord {
  if (!record.providerHandoff) {
    return record
  }
  const { providerHandoff: _cleared, ...rest } = record
  return { ...rest, updatedAt: now }
}
