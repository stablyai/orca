import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  decodePersistedAgentSessionProviderHandleChain,
  type StructuredAgentId
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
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
  now: number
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
  if (commit.restorePrevious && previousHandoff?.fromProvider === commit.provider) {
    const restoredChain = previousHandoff.previousHandleChain
      ? (decodePersistedAgentSessionProviderHandleChain(previousHandoff.previousHandleChain) ?? [])
      : []
    const restoredBoundary = previousHandoff.previousContextBoundary
    return {
      ...kept,
      provider: commit.provider,
      accountHome: commit.accountHome,
      providerHandleChain: restoredChain,
      ...(restoredBoundary ? { providerContextBoundary: restoredBoundary } : {}),
      lease: { ...record.lease, provenHandleLinkId: null },
      ...(cleanOptions ? { options: cleanOptions } : {}),
      ...(commit.permissionMode ? { permissionMode: commit.permissionMode } : {}),
      updatedAt: commit.now
    }
  }
  // Fresh boundary so switching back to a deterministic-ID provider (e.g. Claude) never collides.
  const nextBoundary = {
    operationId: `switch:${commit.now}:${commit.provider}`,
    afterFence: record.lease.runtimeFence,
    clearedAt: commit.now
  }
  return {
    ...kept,
    provider: commit.provider,
    accountHome: commit.accountHome,
    providerHandleChain: [],
    providerContextBoundary: nextBoundary,
    lease: { ...record.lease, provenHandleLinkId: null },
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
