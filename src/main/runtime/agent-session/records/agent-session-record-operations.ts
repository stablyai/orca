import {
  agentSessionOperationKey,
  type AgentSessionOperationDecision,
  type AgentSessionOperationRow
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import type { JournalOperationReceipt } from '../../../native-chat/agent-session-journal/writing/journal-row-writer'
import { isAgentSessionClaimKeyVerifiable } from '../ownership/agent-session-claim-key-retention'
import {
  evaluateAgentSessionMutationOperation,
  type admitAndClaimAgentSessionOperationInto,
  type AgentSessionMutationOperationAdmission,
  type AgentSessionOperationAdmission,
  type claimAgentSessionOperationInto,
  type settleAgentSessionOperationInto
} from '../ownership/agent-session-operation-admission'
import { agentSessionOperationOutcomeReceipt } from './agent-session-operation-receipt'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'

/** The operation ledger: which client requests were admitted, claimed and settled. */
export class AgentSessionRecordOperations {
  constructor(
    private readonly transactions: Pick<
      AgentSessionStoreTransactions,
      'command' | 'commitReceipt' | 'mutationReceipt' | 'readCommandReceipt' | 'state'
    >
  ) {}

  listOperationRows = (): AgentSessionOperationRow[] => [
    ...this.transactions.state.operations.values()
  ]

  getOperationRow = (callerKey: string, operationId: string): AgentSessionOperationRow | null =>
    this.transactions.state.operations.get(agentSessionOperationKey(callerKey, operationId)) ?? null

  isClaimKeyVerifiable = (keyId: string, now: number): boolean =>
    isAgentSessionClaimKeyVerifiable(this.transactions.state, keyId, now)

  admitOperation = (args: AgentSessionOperationAdmission): Promise<AgentSessionOperationDecision> =>
    this.transactions.command({ kind: 'admit', args })

  /** Global send ids survive caller reconnect/identity changes. */
  admitGlobalOperation = (
    args: AgentSessionOperationAdmission
  ): Promise<AgentSessionOperationDecision> =>
    this.transactions.command({ kind: 'global-admit', args })

  admitMutationOperation = (args: AgentSessionMutationOperationAdmission) =>
    this.transactions.command({ kind: 'admit-mutation', args })

  /** Replay evaluation writes nothing; admitMutationOperation owns the transaction. */
  evaluateMutationOperation = (args: AgentSessionMutationOperationAdmission) =>
    evaluateAgentSessionMutationOperation(this.transactions.state, args)

  /** Durable CAS decides which pending replay may run its effect; reading pending alone cannot grant it. */
  claimOperation = (args: Parameters<typeof claimAgentSessionOperationInto>[1]) =>
    this.transactions.command({ kind: 'claim', args })

  admitAndClaimOperation = (args: Parameters<typeof admitAndClaimAgentSessionOperationInto>[1]) =>
    this.transactions.command({ kind: 'admit-launch', args })

  recordOperationOutcome = (
    args: Parameters<typeof settleAgentSessionOperationInto>[1]
  ): Promise<void> =>
    this.transactions.commitReceipt(
      this.transactions.mutationReceipt({ kind: 'operation', operation: args })
    )

  /** Commit settlement with the journal write, including any action-owned record transformation;
   *  new submissions also clear Sleep in that draft. */
  operationOutcomeReceipt = (args: Parameters<typeof agentSessionOperationOutcomeReceipt>[1]) =>
    agentSessionOperationOutcomeReceipt(this.transactions, args)

  commitOperationReceipt = (receipt: JournalOperationReceipt) =>
    this.transactions.commitReceipt(receipt)

  readCommandReceipt = (...args: Parameters<AgentSessionStoreTransactions['readCommandReceipt']>) =>
    this.transactions.readCommandReceipt(...args)
}
