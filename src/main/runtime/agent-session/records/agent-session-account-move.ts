import type { AgentSessionLaunchAccountProof } from '../ownership/agent-session-owner-proof'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isAgentSessionLaunchedAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecordStore } from './agent-session-record-store'

type Move = NonNullable<AgentSessionRecord['pendingAccountMove']>
type Segment = Pick<
  AgentSessionRecord,
  'accountHome' | 'providerSwitchedAtFence' | 'launchedAccount' | 'pendingAccountMove'
>

export function validAccountId(id: unknown): id is string | null {
  return (
    id === null ||
    (typeof id === 'string' && id.trim() !== '' && id.length <= 200 && !id.includes('\0'))
  )
}

export function provenAccountId(record: Segment): string | null | undefined {
  const proof = record.launchedAccount
  if (
    !isAgentSessionLaunchedAccount(proof) ||
    !('variable' in proof.accountHome) ||
    !('variable' in record.accountHome) ||
    proof.accountHome.variable !== record.accountHome.variable ||
    proof.fence <= (record.providerSwitchedAtFence ?? 0)
  ) {
    return undefined
  }
  if (proof.route === 'system' && proof.accountId === undefined) {
    return null
  }
  return proof.route === 'managed' &&
    typeof proof.accountId === 'string' &&
    validAccountId(proof.accountId)
    ? proof.accountId
    : undefined
}

export function pendingAccountMove(record: Segment): Move | undefined {
  const move = record.pendingAccountMove
  return move &&
    move.launchFence === record.launchedAccount?.fence &&
    validAccountId(move.accountId) &&
    provenAccountId(record) !== undefined
    ? move
    : undefined
}

/** The account a chat belongs to: where a person last moved it, even once that one is gone, so it asks. */
export function chatAccountId(record: Segment): string | null | undefined {
  const move = pendingAccountMove(record)
  return move ? move.accountId : provenAccountId(record)
}

export type AccountMoveCommand = {
  kind: 'account-move'
  provider: AgentSessionRecord['provider']
  launchFence: number
  expected: Move | undefined
  destination: { accountId: string | null } | null
  /** Nothing is stopped for it: the chat's next start takes the move. */
  live?: true
}

function checkMove(record: AgentSessionRecord, command: AccountMoveCommand): void {
  const prior = pendingAccountMove(record)
  if (
    record.provider !== command.provider ||
    (record.provider !== 'claude' && record.provider !== 'codex') ||
    record.location.wslDistro !== null ||
    (!command.live &&
      (record.lease.ownerProcess !== null || record.lease.claimStatus !== 'released')) ||
    provenAccountId(record) === undefined ||
    record.launchedAccount?.fence !== command.launchFence ||
    prior?.launchFence !== command.expected?.launchFence ||
    prior?.accountId !== command.expected?.accountId ||
    (command.destination !== null && !validAccountId(command.destination.accountId))
  ) {
    throw agentSessionRefusalError('agent_session_ownership_unknown', { reason: 'leaseMoved' })
  }
}

export function applyAccountMove(
  record: AgentSessionRecord,
  command: AccountMoveCommand
): AgentSessionRecord {
  checkMove(record, command)
  const { pendingAccountMove: _previous, ...rest } = record
  return command.destination
    ? {
        ...rest,
        pendingAccountMove: {
          accountId: command.destination.accountId,
          launchFence: command.launchFence
        }
      }
    : rest
}

export async function commitAccountMove(
  store: Pick<AgentSessionRecordStore, 'updateRecord' | 'requireWritableRecord'>,
  expected: AgentSessionRecord,
  destination: AccountMoveCommand['destination'],
  check: () => void,
  live?: true
): Promise<Move | undefined> {
  const command: AccountMoveCommand = {
    kind: 'account-move',
    provider: expected.provider,
    launchFence: expected.launchedAccount?.fence ?? 0,
    expected: pendingAccountMove(expected),
    destination,
    ...(live ? { live } : {})
  }
  const record = await store.updateRecord(expected.sessionId, command, () => {
    check()
    checkMove(store.requireWritableRecord(expected.sessionId), command)
  })
  return record.pendingAccountMove
}

export function reconcileAccountMove(
  previous: AgentSessionRecord,
  proved: AgentSessionRecord,
  kind: AgentSessionLaunchAccountProof['kind']
): AgentSessionRecord {
  const move = pendingAccountMove(previous)
  if (
    !move ||
    !proved.launchedAccount ||
    proved.launchedAccount.fence <= move.launchFence ||
    proved.pendingAccountMove?.launchFence !== move.launchFence ||
    proved.pendingAccountMove.accountId !== move.accountId
  ) {
    return proved
  }
  if (kind === 'kept') {
    return { ...proved, pendingAccountMove: { ...move, launchFence: proved.launchedAccount.fence } }
  }
  const { pendingAccountMove: _consumed, ...rest } = proved
  return rest
}
