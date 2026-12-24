import type { AgentSessionRecordStore } from './agent-session-record-store'
import {
  isClaudeSessionAccount,
  type ClaudeSessionAccount
} from '../../../../shared/agent-session/lifecycle/accounts/claude-session-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import type { TargetAccount } from '../launch/structured-agent-account-route'

export type ClaudeSessionAccountCommand = {
  kind: 'claude-account'
  account: ClaudeSessionAccount | null
  expectedFence: number
}

export function canChooseClaudeSessionAccount(record: AgentSessionRecord): boolean {
  return (
    record.provider === 'claude' &&
    isNativeLocalLocation(record.location) &&
    record.lease.claimStatus === 'released' &&
    record.lease.ownerProcess === null &&
    record.providerHandleChain.length === 0 &&
    record.launchedAccount === undefined &&
    record.providerHandoff === undefined
  )
}

export function chooseClaudeSessionAccount(
  record: AgentSessionRecord,
  command: ClaudeSessionAccountCommand
): AgentSessionRecord {
  if (
    !canChooseClaudeSessionAccount(record) ||
    record.lease.runtimeFence !== command.expectedFence ||
    (command.account !== null && !isClaudeSessionAccount(command.account))
  ) {
    throw new Error('agent_session_checkpoint_stale')
  }
  const { claudeAccount: _previous, ...rest } = record
  return command.account ? { ...rest, claudeAccount: command.account } : rest
}

export function claudeSessionAccountTarget(
  record: AgentSessionRecord,
  store: Pick<AgentSessionRecordStore, 'selectWritableRecord'>
): TargetAccount | undefined {
  const account = record.provider === 'claude' ? record.claudeAccount : undefined
  if (!account) {
    return undefined
  }
  return {
    accountId: account.accountId,
    current: () => {
      const selected = store.selectWritableRecord(record.sessionId)
      const latest = selected.kind === 'writable' ? selected.record : null
      return (
        latest?.provider === 'claude' &&
        latest.lease.runtimeFence === record.lease.runtimeFence &&
        latest.claudeAccount?.accountId === account.accountId
      )
    }
  }
}
