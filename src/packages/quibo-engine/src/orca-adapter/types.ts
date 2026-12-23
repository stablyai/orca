export const ORCA_RPC_METHODS = {
  worktreeCreate: 'worktree.create',
  worktreeActivate: 'worktree.activate',
  worktreeSleep: 'worktree.sleep',
  agentLaunch: 'agent.launch',
  terminalCreate: 'terminal.create',
  botsList: 'bots.groups.list',
  botsCreate: 'bots.groups.create',
  botsSend: 'bots.groups.send',
  botsStop: 'bots.groups.stop',
  botsDelete: 'bots.groups.delete',
  automationList: 'automation.list',
  automationCreate: 'automation.create',
  automationUpdate: 'automation.update',
  automationDelete: 'automation.delete',
  automationRunNow: 'automation.runNow',
  automationRuns: 'automation.runs',
  accountsList: 'accounts.listData',
  accountsSelect: 'accounts.selectData',
  gateResolve: 'orchestration.gateResolve',
  sessionTabsList: 'session.tabs.list',
  worktreeShow: 'worktree.show',
  terminalList: 'terminal.list',
  terminalRead: 'terminal.read',
  terminalSend: 'terminal.send',
  runBrokered: 'quibo.runBrokered'
} as const

export type OrcaRpcMethod = (typeof ORCA_RPC_METHODS)[keyof typeof ORCA_RPC_METHODS]

export type OrcaRole = 'anonymous' | 'viewer' | 'slack-member' | 'member' | 'bot-worker' | 'owner'

export type OrcaOperation =
  | 'read'
  | 'dispatch-work'
  | 'manage-bots'
  | 'manage-automations'
  | 'manage-accounts'
  | 'approve-gate'

export type HumanGateKind = 'spec' | 'merge' | 'deploy'

export type OrcaCaller = {
  readonly memberId: string
  readonly orgId: string
  readonly role: OrcaRole
  readonly source: 'app' | 'engine' | 'slack' | 'bot'
}

export type OrgOrcaProfile = {
  readonly orgId: string
  readonly profileId: string
  readonly endpoint: string
  readonly maxWorkers: number
}

export type OrcaRpcRequest = {
  readonly profileId: string
  readonly method: OrcaRpcMethod
  readonly params: Record<string, unknown>
}

export type OrcaRpcTransport = {
  call<TResult = unknown>(request: OrcaRpcRequest): Promise<TResult>
}

export type OrcaAuditEntry = {
  readonly at: string
  readonly orgId: string
  readonly profileId: string
  readonly memberId: string
  readonly role: OrcaRole
  readonly operation: OrcaOperation
  readonly method: OrcaRpcMethod
  readonly allowed: boolean
  readonly reason?: string
}

export type OrcaAdapterErrorCode =
  | 'ORG_NOT_MAPPED'
  | 'PROFILE_CONFLICT'
  | 'FORBIDDEN_CROSS_ORG'
  | 'FORBIDDEN_ROLE'
  | 'SIGNED_APPROVAL_REQUIRED'
  | 'ORCA_CLOUD_FORBIDDEN'
  | 'TRANSPORT_ERROR'

export class OrcaAdapterError extends Error {
  readonly code: OrcaAdapterErrorCode

  constructor(code: OrcaAdapterErrorCode, message: string) {
    super(message)
    this.name = 'OrcaAdapterError'
    this.code = code
  }
}
