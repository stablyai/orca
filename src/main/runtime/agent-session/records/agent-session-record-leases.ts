import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionOwnerProbe } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type {
  AgentSessionFailedAcquisitionSettlement,
  AgentSessionFailedPostAcquisitionAttachmentSettlement
} from '../ownership/agent-session-acquisition-failure-settlement'
import type { AgentSessionLeaseRenewal } from '../ownership/agent-session-lease-renewal'
import type { AgentSessionProcessIdentityCommit } from '../ownership/agent-session-lease-transitions'
import type { createAgentSessionOwnerProof } from '../ownership/agent-session-owner-proof'
import type {
  AgentSessionReserveRequest,
  AgentSessionReserveResult
} from '../ownership/agent-session-reservation-admission'
import {
  collectAgentSessionRestartProbes,
  type AgentSessionRestartProbeArgs
} from '../ownership/agent-session-restart-reconciliation'
import type { AgentSessionRecordForgets } from './agent-session-record-forgets'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'

export const AGENT_SESSION_LEASE_TTL_MS = 180_000

/** Who owns each chat's provider process: reserving, proving, renewing and ending leases. */
export class AgentSessionRecordLeases {
  constructor(
    private readonly transactions: Pick<
      AgentSessionStoreTransactions,
      'command' | 'leaseHolders' | 'legacySessionTabIds' | 'record' | 'replacedRuntimes' | 'state'
    >,
    private readonly chats: Pick<AgentSessionRecordForgets, 'refuseDeletedSession'> & {
      getRecord: (sessionId: string) => AgentSessionRecord | null
    }
  ) {}

  /** Records whose lease may be held: what renewal and restart reconciliation visit. */
  hasUnreconciledLease = (): boolean => this.transactions.leaseHolders.hasUnreconciled()

  listLeaseHolders = (): AgentSessionRecord[] =>
    this.transactions.leaseHolders.list(this.transactions.state)

  /** Replaced runtimes captured at load; absent for sessions this runtime created. */
  replacedRuntime = (sessionId: string) => this.transactions.replacedRuntimes.get(sessionId)

  reserveOwner = async (
    request: AgentSessionReserveRequest,
    check?: () => void
  ): Promise<AgentSessionReserveResult> => {
    this.chats.refuseDeletedSession(request.sessionId)
    return this.transactions.command(
      {
        kind: 'reserve',
        request: {
          ...request,
          spawnToken:
            typeof request.spawnToken === 'function' ? request.spawnToken() : request.spawnToken
        },
        leaseTtlMs: AGENT_SESSION_LEASE_TTL_MS,
        legacyTabIds: this.transactions.legacySessionTabIds
      },
      check
    )
  }

  commitProcessIdentity = (args: AgentSessionProcessIdentityCommit): Promise<AgentSessionRecord> =>
    this.transactions.record(args.sessionId, { kind: 'process', args })

  proveOwner = (args: Parameters<ReturnType<typeof createAgentSessionOwnerProof>>[0]) =>
    this.transactions.record(args.sessionId, {
      kind: 'prove',
      args,
      leaseTtlMs: AGENT_SESSION_LEASE_TTL_MS
    })

  settleFailedAcquisition = (args: AgentSessionFailedAcquisitionSettlement) =>
    this.transactions.command({ kind: 'failed-acquisition', args, attached: false })

  settleFailedPostAcquisitionAttachment = (
    args: AgentSessionFailedPostAcquisitionAttachmentSettlement
  ) => this.transactions.command({ kind: 'failed-acquisition', args, attached: true })

  renewLease = (args: AgentSessionLeaseRenewal): Promise<AgentSessionRecord> =>
    this.renewLeases([args]).then(([renewed]) => renewed)

  renewLeases = (renewals: readonly AgentSessionLeaseRenewal[]): Promise<AgentSessionRecord[]> =>
    this.transactions.command({ kind: 'renew', renewals, leaseTtlMs: AGENT_SESSION_LEASE_TTL_MS })

  async evictProvenDeadOwner(args: {
    sessionId: string
    expectedFence: number
    probe: AgentSessionOwnerProbe
    now: number
  }): Promise<AgentSessionRecord> {
    return this.transactions.record(args.sessionId, { kind: 'evict', args })
  }

  /** Reconcile loaded leases before writer admission. Newer databases keep verdicts in memory only and cannot grant writers. */
  async reconcileOnRestart(args: AgentSessionRestartProbeArgs) {
    const probes = await collectAgentSessionRestartProbes(
      { listLeaseHolders: this.listLeaseHolders, getRecord: this.chats.getRecord },
      args
    )
    return this.transactions.command({ kind: 'restart', probes, now: args.now })
  }
}
