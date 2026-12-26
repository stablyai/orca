import type { ClaudeChatAccount } from '../../../claude/structured/launch/claude-chat-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  pendingAccountMove,
  provenAccountId,
  validAccountId
} from '../records/agent-session-account-move'

export type TargetAccount = {
  readonly accountId: string | null
  /** Bound by the host to this session, provider and acquisition. */
  readonly current: () => boolean
}

export type StructuredLaunchRequest = {
  identity: AgentSessionJournalIdentity
  /** The reservation's token, which the seal hands the child. */
  spawnToken: string
  accountFence?: AgentSessionRecord['accountHome']
  targetAccount?: TargetAccount
  resumeAccount?: ClaudeChatAccount
  start?: { startedFor: string | undefined; passive: boolean; current: () => boolean }
  permissionMode?: AgentChatPermissionChoice
}

type AccountFacts = {
  executionHostId: string
  provider: AgentSessionRecord['provider']
  hostCredentials: boolean
  live: boolean
  selectedId: string | null
  hostPick?: { id: string | null; by: 'person' | 'automatic'; keep?: true }
  autoSwitch: boolean
  availability: Pick<ReadonlyMap<string | null, 'available' | 'removed' | 'unavailable'>, 'get'>
  attempt?: { accountId: string | null }
}

type KeptFailure = 'removed' | 'signed_out' | 'cannot_check'
export type StructuredAccountRoute =
  | { kind: 'existing' }
  | { kind: 'keep-child' }
  | { kind: 'account'; accountId: string | null }
  | { kind: 'unavailable'; reason?: KeptFailure; accountId?: string | null }

export function structuredAgentAccountRoute(
  record: AgentSessionRecord,
  facts?: AccountFacts
): StructuredAccountRoute {
  const proven = provenAccountId(record)
  if (
    !facts ||
    !facts.hostCredentials ||
    facts.executionHostId !== record.location.executionHostId ||
    record.location.wslDistro !== null ||
    facts.provider !== record.provider ||
    (record.provider !== 'claude' && record.provider !== 'codex') ||
    proven === undefined
  ) {
    return { kind: 'existing' }
  }
  if (facts.live) {
    return facts.attempt ? { kind: 'unavailable' } : { kind: 'keep-child' }
  }
  return routeKnownAccount(facts, proven, pendingAccountMove(record))
}

export function routeKnownAccount(
  facts: AccountFacts,
  proven: string | null,
  move?: { accountId: string | null }
): StructuredAccountRoute {
  const { selectedId, hostPick, availability, attempt } = facts
  const kept = hostPick?.id === selectedId && hostPick.by === 'person' && hostPick.keep
  if (!attempt && facts.provider === 'claude' && !kept) {
    return { kind: 'existing' }
  }
  const automatic =
    hostPick === undefined
      ? facts.autoSwitch
      : hostPick?.by === 'automatic' && hostPick.id === selectedId && validAccountId(selectedId)
  const keep = move && availability.get(move.accountId) !== 'removed' ? move.accountId : proven
  const accountId = attempt ? attempt.accountId : automatic ? selectedId : keep
  const state = availability.get(accountId)
  if (validAccountId(accountId) && state === 'available') {
    return { kind: 'account', accountId }
  }
  const reason =
    state === 'removed' ? 'removed' : state === 'unavailable' ? 'signed_out' : 'cannot_check'
  return { kind: 'unavailable', accountId, reason }
}

export function manualAccountMovesEnabled(provider: string): boolean {
  return provider === 'claude'
}
