import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { nextAgentSessionFence } from '../../../../shared/agent-session/lifecycle/leases/agent-session-next-fence'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  decodePersistedAgentSessionProviderHandleChain,
  encodePersistedAgentSessionProviderHandleChain,
  type StructuredAgentId
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  stagedTargetSelectionsEqual,
  type AgentSessionHarnessSwitchRow,
  type AgentSessionProviderHandoff,
  type StructuredAgentSessionStagedTargetSelection
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  MAX_AGENT_SESSION_EARLIER_PROVIDER_HANDLE_CHAINS as MAX_EARLIER_HANDLE_CHAINS,
  type AgentSessionEarlierProviderHandleChain
} from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-earlier-provider-handle-chain'
import { withoutAgentSessionInstructionsKey } from './agent-session-instructions-receipt'

export type AgentSessionProviderSwitchCommit = {
  provider: StructuredAgentId
  accountHome: AgentSessionAccountHome
  options?: Record<string, string>
  permissionMode?: string
  handoff?: AgentSessionProviderHandoff
  /** The transcript divider this switch owes; absent when the chat had no history. */
  divider?: AgentSessionHarnessSwitchRow
  /** Restore the original provider's native handle chain when switching back before sending. */
  restorePrevious?: boolean
  /** Operation ID for the fresh provider context boundary minted on a non-restore switch. */
  switchBoundaryOperationId?: string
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

function sameEarlierProviderHandleChain(
  left: AgentSessionEarlierProviderHandleChain,
  right: AgentSessionEarlierProviderHandleChain
): boolean {
  return (
    left.provider === right.provider &&
    agentSessionAccountHomesEqual(left.accountHome, right.accountHome) &&
    JSON.stringify(left.handleChain) === JSON.stringify(right.handleChain)
  )
}

function appendEarlierProviderHandleChain(
  earlier: readonly AgentSessionEarlierProviderHandleChain[] | undefined,
  snapshot: AgentSessionEarlierProviderHandleChain | null
): AgentSessionEarlierProviderHandleChain[] | undefined {
  if (!snapshot) {
    return earlier ? [...earlier] : undefined
  }
  const next = (earlier ?? []).filter((entry) => !sameEarlierProviderHandleChain(entry, snapshot))
  next.push(snapshot)
  return next.slice(-MAX_EARLIER_HANDLE_CHAINS)
}

function withoutEarlierProviderHandleChain(
  earlier: readonly AgentSessionEarlierProviderHandleChain[] | undefined,
  snapshot: AgentSessionEarlierProviderHandleChain | null
): AgentSessionEarlierProviderHandleChain[] | undefined {
  if (!earlier || !snapshot) {
    return earlier ? [...earlier] : undefined
  }
  const next = earlier.filter((entry) => !sameEarlierProviderHandleChain(entry, snapshot))
  return next.length === 0 ? undefined : next.length === earlier.length ? [...earlier] : next
}

function handleChainSnapshot(
  provider: StructuredAgentId,
  accountHome: AgentSessionRecord['accountHome'],
  chain: AgentSessionRecord['providerHandleChain']
): AgentSessionEarlierProviderHandleChain | null {
  return chain.length > 0
    ? { provider, accountHome, handleChain: encodePersistedAgentSessionProviderHandleChain(chain) }
    : null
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
    earlierProviderHandleChains: previousEarlier,
    providerContextBoundary: _previousBoundary,
    launchedAccount: _launchedAccount,
    acquiredAccount: _acquiredAccount,
    launchArgs: _launchArgs,
    options: _previousOptions,
    permissionMode: _previousPermissionMode,
    providerSwitchDivider: _previousDivider,
    providerConversationTitle: _previousProviderTitle,
    stagedTargetSelection: previousStaged,
    defaultSwitchDismissedAt: _clearedDismissedAt,
    pendingModelChange: _clearedPendingModelChange,
    ...kept
  } = withoutAgentSessionInstructionsKey(record)
  const keptStaged =
    previousStaged && previousStaged.agent !== commit.provider
      ? { stagedTargetSelection: previousStaged }
      : {}
  const cleanOptions =
    commit.options && Object.keys(commit.options).length > 0 ? { ...commit.options } : undefined
  const nextFence = nextAgentSessionFence(record.lease)
  const nextLease = { ...record.lease, runtimeFence: nextFence, provenHandleLinkId: null }
  const divider = commit.divider ? { providerSwitchDivider: commit.divider } : {}
  if (
    commit.restorePrevious &&
    previousHandoff &&
    canRestorePreviousProviderHandleChain(record, commit.provider, commit.accountHome)
  ) {
    const restoredChain = previousHandoff.previousHandleChain
      ? (decodePersistedAgentSessionProviderHandleChain(previousHandoff.previousHandleChain) ?? [])
      : []
    const restoredBoundary = previousHandoff.previousContextBoundary
    const earlier = withoutEarlierProviderHandleChain(
      previousEarlier,
      handleChainSnapshot(commit.provider, commit.accountHome, restoredChain)
    )
    return {
      ...kept,
      providerSwitchedAtFence: nextFence,
      provider: commit.provider,
      accountHome: commit.accountHome,
      providerHandleChain: restoredChain,
      ...(earlier ? { earlierProviderHandleChains: earlier } : {}),
      ...(restoredBoundary ? { providerContextBoundary: restoredBoundary } : {}),
      lease: nextLease,
      ...(cleanOptions ? { options: cleanOptions } : {}),
      ...(commit.permissionMode ? { permissionMode: commit.permissionMode } : {}),
      ...keptStaged,
      ...divider,
      updatedAt: commit.now
    }
  }
  // Fresh boundary so switching back to a deterministic-ID provider (e.g. Claude) never collides.
  const nextBoundary = {
    operationId: commit.switchBoundaryOperationId ?? `switch:${commit.now}:${commit.provider}`,
    afterFence: nextFence,
    clearedAt: commit.now
  }
  const earlier = appendEarlierProviderHandleChain(
    previousEarlier,
    handleChainSnapshot(record.provider, record.accountHome, record.providerHandleChain)
  )
  return {
    ...kept,
    providerSwitchedAtFence: nextFence,
    provider: commit.provider,
    accountHome: commit.accountHome,
    providerHandleChain: [],
    ...(earlier ? { earlierProviderHandleChains: earlier } : {}),
    providerContextBoundary: nextBoundary,
    lease: nextLease,
    ...(cleanOptions ? { options: cleanOptions } : {}),
    ...(commit.permissionMode ? { permissionMode: commit.permissionMode } : {}),
    ...(commit.handoff ? { providerHandoff: commit.handoff } : {}),
    ...keptStaged,
    ...divider,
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
  const { providerHandoff, ...rest } = record
  const preserved =
    providerHandoff.previousHandleChain !== undefined
      ? handleChainSnapshot(
          providerHandoff.fromProvider,
          providerHandoff.previousAccountHome ?? record.accountHome,
          decodePersistedAgentSessionProviderHandleChain(providerHandoff.previousHandleChain) ?? []
        )
      : null
  const earlier = appendEarlierProviderHandleChain(record.earlierProviderHandleChains, preserved)
  return {
    ...rest,
    ...(earlier ? { earlierProviderHandleChains: earlier } : {}),
    updatedAt: now
  }
}

export type AgentSessionProviderSwitchCommand =
  | { kind: 'commit-provider-switch'; commit: AgentSessionProviderSwitchCommit }
  | { kind: 'clear-provider-handoff'; now: number; expectedSwitchFence?: number | null }
  | {
      kind: 'staged-target-selection'
      targetSelection: StructuredAgentSessionStagedTargetSelection | null
      onlyIfAgent?: StructuredAgentId
      dismissedAt?: number | null
      now: number
    }

export function applyAgentSessionProviderSwitchCommand(
  record: AgentSessionRecord,
  command: AgentSessionProviderSwitchCommand
): AgentSessionRecord {
  if (command.kind === 'commit-provider-switch') {
    return commitAgentSessionProviderSwitch(record, command.commit)
  }
  if (command.kind === 'clear-provider-handoff') {
    return command.expectedSwitchFence === undefined ||
      command.expectedSwitchFence === (record.providerSwitchedAtFence ?? null)
      ? clearAgentSessionProviderHandoff(record, command.now)
      : record
  }
  return setAgentSessionStagedTargetSelection(
    record,
    command.targetSelection,
    command.now,
    command.onlyIfAgent,
    command.dismissedAt
  )
}

export function setAgentSessionStagedTargetSelection(
  record: AgentSessionRecord,
  targetSelection: StructuredAgentSessionStagedTargetSelection | null,
  now: number,
  onlyIfAgent?: StructuredAgentId,
  dismissedAt?: number | null
): AgentSessionRecord {
  if (onlyIfAgent !== undefined && record.stagedTargetSelection?.agent !== onlyIfAgent) {
    return record
  }
  const nextDismissed =
    dismissedAt === undefined ? record.defaultSwitchDismissedAt : (dismissedAt ?? undefined)
  const { defaultSwitchDismissedAt: _oldDismissed, ...withoutDismissed } = record
  const base =
    nextDismissed !== undefined
      ? { ...withoutDismissed, defaultSwitchDismissedAt: nextDismissed }
      : withoutDismissed
  const moved = nextDismissed !== record.defaultSwitchDismissedAt
  if (targetSelection === null || targetSelection.agent === record.provider) {
    if (!record.stagedTargetSelection && !moved) {
      return record
    }
    const { stagedTargetSelection: _cleared, ...rest } = base
    return { ...rest, updatedAt: now }
  }
  if (stagedTargetSelectionsEqual(record.stagedTargetSelection, targetSelection) && !moved) {
    return record
  }
  return { ...base, stagedTargetSelection: targetSelection, updatedAt: now }
}
