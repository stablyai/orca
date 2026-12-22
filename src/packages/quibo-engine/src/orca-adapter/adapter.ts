import { assertNoOrcaCloud, type OrcaProfileCloudStatus } from './cloud-guard'
import type { OrgProfileRegistry } from './profile-registry'
import { assertOrcaPermission } from './rbac'
import {
  ORCA_RPC_METHODS,
  type HumanGateKind,
  type OrcaAuditEntry,
  type OrcaCaller,
  type OrcaOperation,
  type OrcaRpcMethod,
  type OrcaRpcTransport
} from './types'

export type OrcaAdapterOptions = {
  readonly registry: OrgProfileRegistry
  readonly transport: OrcaRpcTransport
  readonly onAudit?: (entry: OrcaAuditEntry) => void
  readonly now?: () => Date
  readonly getProfileCloudStatus?: (
    profileId: string
  ) => Promise<OrcaProfileCloudStatus> | OrcaProfileCloudStatus
}

export type OrcaAdapter = {
  listBots(caller: OrcaCaller, orgId: string): Promise<unknown[]>
  createBot(
    caller: OrcaCaller,
    orgId: string,
    input: { id?: string; name: string; soul?: string; [key: string]: unknown }
  ): Promise<unknown>
  sendToBot(
    caller: OrcaCaller,
    orgId: string,
    input: { botId: string; text: string }
  ): Promise<unknown>
  stopBot(caller: OrcaCaller, orgId: string, botId: string): Promise<unknown>
  deleteBot(caller: OrcaCaller, orgId: string, botId: string): Promise<unknown>

  listAutomations(caller: OrcaCaller, orgId: string): Promise<unknown[]>
  createAutomation(
    caller: OrcaCaller,
    orgId: string,
    input: {
      id?: string
      name: string
      schedule?: string
      enabled?: boolean
      [key: string]: unknown
    }
  ): Promise<unknown>
  updateAutomation(
    caller: OrcaCaller,
    orgId: string,
    input: { id: string; name?: string; schedule?: string; enabled?: boolean }
  ): Promise<unknown>
  deleteAutomation(caller: OrcaCaller, orgId: string, id: string): Promise<unknown>
  runAutomationNow(caller: OrcaCaller, orgId: string, id: string): Promise<unknown>
  listAutomationRuns(caller: OrcaCaller, orgId: string, id: string): Promise<unknown[]>

  createWorktree(
    caller: OrcaCaller,
    orgId: string,
    input: { repoPath: string; branch: string; ticketKey: string }
  ): Promise<unknown>
  launchAgent(
    caller: OrcaCaller,
    orgId: string,
    input: { worktreePath: string; prompt: string; agent?: string }
  ): Promise<unknown>
  listAccounts(caller: OrcaCaller, orgId: string): Promise<unknown>
  selectAccount(caller: OrcaCaller, orgId: string, accountId: string): Promise<unknown>
  resolveHumanGate(
    caller: OrcaCaller,
    orgId: string,
    input: {
      gateId: string
      kind: HumanGateKind
      decision: 'approve' | 'reject'
      signedApprovalId?: string | null
    }
  ): Promise<unknown>
}

export function createOrcaAdapter(options: OrcaAdapterOptions): OrcaAdapter {
  const { registry, transport, onAudit, getProfileCloudStatus } = options
  const now = options.now ?? (() => new Date())

  async function invoke<TResult>(
    caller: OrcaCaller,
    orgId: string,
    operation: OrcaOperation,
    method: OrcaRpcMethod,
    params: Record<string, unknown>,
    gate?: { kind: HumanGateKind; signedApprovalId?: string | null }
  ): Promise<TResult> {
    const profile = registry.resolve(orgId)
    try {
      assertOrcaPermission({ caller, targetOrgId: orgId, operation, gate })
      if (getProfileCloudStatus) {
        assertNoOrcaCloud(await getProfileCloudStatus(profile.profileId))
      }
    } catch (error) {
      onAudit?.({
        at: now().toISOString(),
        orgId,
        profileId: profile.profileId,
        memberId: caller.memberId,
        role: caller.role,
        operation,
        method,
        allowed: false,
        reason: error instanceof Error ? error.message : String(error)
      })
      throw error
    }

    onAudit?.({
      at: now().toISOString(),
      orgId,
      profileId: profile.profileId,
      memberId: caller.memberId,
      role: caller.role,
      operation,
      method,
      allowed: true
    })

    return transport.call<TResult>({
      profileId: profile.profileId,
      method,
      params
    })
  }

  return {
    listBots: async (caller, orgId) => {
      const res = await invoke<unknown>(caller, orgId, 'read', ORCA_RPC_METHODS.botsList, {})
      if (Array.isArray(res)) {
        return res
      }
      if (
        typeof res === 'object' &&
        res !== null &&
        Array.isArray((res as { groups?: unknown }).groups)
      ) {
        return (res as { groups: unknown[] }).groups
      }
      return []
    },
    createBot: (caller, orgId, input) =>
      invoke(caller, orgId, 'manage-bots', ORCA_RPC_METHODS.botsCreate, { ...input }),
    sendToBot: (caller, orgId, input) =>
      invoke(caller, orgId, 'dispatch-work', ORCA_RPC_METHODS.botsSend, { ...input }),
    stopBot: (caller, orgId, botId) =>
      invoke(caller, orgId, 'dispatch-work', ORCA_RPC_METHODS.botsStop, { botId }),
    deleteBot: (caller, orgId, botId) =>
      invoke(caller, orgId, 'manage-bots', ORCA_RPC_METHODS.botsDelete, { botId }),

    listAutomations: async (caller, orgId) => {
      const res = await invoke<unknown>(caller, orgId, 'read', ORCA_RPC_METHODS.automationList, {})
      if (Array.isArray(res)) {
        return res
      }
      if (
        typeof res === 'object' &&
        res !== null &&
        Array.isArray((res as { automations?: unknown }).automations)
      ) {
        return (res as { automations: unknown[] }).automations
      }
      return []
    },
    createAutomation: (caller, orgId, input) =>
      invoke(caller, orgId, 'manage-automations', ORCA_RPC_METHODS.automationCreate, { ...input }),
    updateAutomation: (caller, orgId, input) =>
      invoke(caller, orgId, 'manage-automations', ORCA_RPC_METHODS.automationUpdate, { ...input }),
    deleteAutomation: (caller, orgId, id) =>
      invoke(caller, orgId, 'manage-automations', ORCA_RPC_METHODS.automationDelete, { id }),
    runAutomationNow: (caller, orgId, id) =>
      invoke(caller, orgId, 'dispatch-work', ORCA_RPC_METHODS.automationRunNow, { id }),
    listAutomationRuns: (caller, orgId, id) =>
      invoke<unknown[]>(caller, orgId, 'read', ORCA_RPC_METHODS.automationRuns, { id }),

    createWorktree: (caller, orgId, input) =>
      invoke(caller, orgId, 'dispatch-work', ORCA_RPC_METHODS.worktreeCreate, { ...input }),
    launchAgent: (caller, orgId, input) =>
      invoke(caller, orgId, 'dispatch-work', ORCA_RPC_METHODS.agentLaunch, { ...input }),
    listAccounts: (caller, orgId) =>
      invoke(caller, orgId, 'read', ORCA_RPC_METHODS.accountsList, {}),
    selectAccount: (caller, orgId, accountId) =>
      invoke(caller, orgId, 'manage-accounts', ORCA_RPC_METHODS.accountsSelect, { accountId }),
    resolveHumanGate: (caller, orgId, input) =>
      invoke(
        caller,
        orgId,
        'approve-gate',
        ORCA_RPC_METHODS.gateResolve,
        {
          gateId: input.gateId,
          kind: input.kind,
          decision: input.decision,
          signedApprovalId: input.signedApprovalId
        },
        { kind: input.kind, signedApprovalId: input.signedApprovalId }
      )
  }
}
