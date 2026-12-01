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
import type {
  AgentSessionJournalPosition,
  AgentSessionPendingProviderSwitch,
  AgentSessionProviderHandoff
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
  /** Journal cursor at commit time; cards queued earlier drop outgoing-provider options. */
  switchedAtPosition?: AgentSessionJournalPosition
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

export function stageAgentSessionPendingProviderSwitch(
  record: AgentSessionRecord,
  pending: AgentSessionPendingProviderSwitch,
  now: number
): AgentSessionRecord {
  return {
    ...record,
    pendingProviderSwitch: pending,
    updatedAt: now
  }
}

export function clearAgentSessionPendingProviderSwitch(
  record: AgentSessionRecord,
  now: number
): AgentSessionRecord {
  if (!record.pendingProviderSwitch) {
    return record
  }
  const { pendingProviderSwitch: _cleared, ...rest } = record
  return { ...rest, updatedAt: now }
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
    pendingProviderSwitch: _pending,
    providerHandoff: previousHandoff,
    providerContextBoundary: _previousBoundary,
    launchedAccount: _launchedAccount,
    acquiredAccount: _acquiredAccount,
    launchArgs: _launchArgs,
    options: _previousOptions,
    permissionMode: _previousPermissionMode,
    ...kept
  } = withoutAgentSessionInstructionsKey(record)
  const cleanOptions =
    commit.options && Object.keys(commit.options).length > 0 ? { ...commit.options } : undefined
  const switchedAtField = commit.switchedAtPosition
    ? { providerSwitchedAt: commit.switchedAtPosition }
    : record.providerSwitchedAt
      ? { providerSwitchedAt: record.providerSwitchedAt }
      : {}
  const nextFence = nextAgentSessionFence(record.lease)
  const nextLease = { ...record.lease, runtimeFence: nextFence, provenHandleLinkId: null }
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
      ...switchedAtField,
      providerSwitchedAtFence: nextFence,
      provider: commit.provider,
      accountHome: commit.accountHome,
      providerHandleChain: restoredChain,
      ...(restoredBoundary ? { providerContextBoundary: restoredBoundary } : {}),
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
    ...switchedAtField,
    providerSwitchedAtFence: nextFence,
    provider: commit.provider,
    accountHome: commit.accountHome,
    providerHandleChain: [],
    providerContextBoundary: nextBoundary,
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
