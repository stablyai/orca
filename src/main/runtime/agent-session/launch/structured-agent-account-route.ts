import type { RefillGuard } from '../../../codex/structured/launch/codex-refill-login'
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
  start?: {
    startedFor: string | undefined
    passive: boolean
    current: () => boolean
  } & RefillGuard
  permissionMode?: AgentChatPermissionChoice
}

type AccountFacts = {
  executionHostId: string
  provider: AgentSessionRecord['provider']
  hostCredentials: boolean
  live: boolean
  selectedId: string | null
  hostPick?: { id: string | null; by: 'person' | 'automatic' }
  autoSwitch: boolean
  availability: ReadonlyMap<string | null, 'available' | 'removed' | 'unavailable'>
  attempt?: { accountId: string | null }
}

export type StructuredAccountRoute =
  | { kind: 'existing' }
  | { kind: 'keep-child' }
  | { kind: 'account'; accountId: string | null }
  | { kind: 'unavailable' }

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
  const { selectedId, hostPick, availability, attempt } = facts
  const automatic =
    hostPick === undefined
      ? facts.autoSwitch
      : hostPick?.by === 'automatic' && hostPick.id === selectedId && validAccountId(selectedId)
  const move = pendingAccountMove(record)
  const keep = move && availability.get(move.accountId) !== 'removed' ? move.accountId : proven
  const accountId = attempt ? attempt.accountId : automatic ? selectedId : keep
  return validAccountId(accountId) && availability.get(accountId) === 'available'
    ? { kind: 'account', accountId }
    : { kind: 'unavailable' }
}
