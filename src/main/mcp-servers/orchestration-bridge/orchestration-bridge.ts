// Which Codex chats get the bridge, and for how long. Off unless Orca was started with
// ORCA_CODEX_ORCHESTRATION_BRIDGE=1 and the owner's policy file is enabled and names the workspace.
import { unwatchFile, watchFile } from 'node:fs'
import type { BotToolServer } from '../../../shared/bot-tools'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionLeaseAdmitsWriter } from '../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { botOfSession } from '../../bots/bot-session-tabs'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  isStructuredWorkerChat,
  structuredChatHasActiveDispatch
} from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-custody'
import { OrchestrationBridgeApprovals, type AskSendOnce } from './orchestration-bridge-approval'
import { orchestrationBridgeAuditLog } from './orchestration-bridge-audit'
import {
  OrchestrationBridgeGrants,
  type OrchestrationBridgeGrant
} from './orchestration-bridge-grants'
import { OrchestrationBridgeOperations } from './orchestration-bridge-operations'
import {
  readOrchestrationBridgePolicy,
  realPathOf,
  rulesFor,
  type OrchestrationBridgePolicy
} from './orchestration-bridge-policy'
import { ORCHESTRATION_BRIDGE_SERVER_NAME } from './orchestration-bridge-name'
import { BridgeRefusal } from './orchestration-bridge-schemas'
import { OrchestrationBridgeServer } from './orchestration-bridge-server'
import type { CodexOrchestrationBridge } from './orchestration-bridge-slot'

const POLICY_POLL_MS = 1_000

export type OrchestrationBridgeDeps = {
  runtime: OrcaRuntimeService
  policyFile: string
  auditFile: string
  workspacesRoot: () => string
  ask: AskSendOnce
}

export class OrchestrationBridge implements CodexOrchestrationBridge {
  private readonly grants = new OrchestrationBridgeGrants((id) => this.server.endSessionsOf(id))
  private readonly server: OrchestrationBridgeServer
  private readonly onPolicyWritten = (): void => void this.policy()

  constructor(private readonly deps: OrchestrationBridgeDeps) {
    const operations = new OrchestrationBridgeOperations({
      runtime: deps.runtime,
      approvals: new OrchestrationBridgeApprovals(deps.ask),
      audit: orchestrationBridgeAuditLog(deps.auditFile),
      policy: () => this.policy(),
      workspacesRoot: deps.workspacesRoot,
      assertMayAct: (grant) => this.assertMayAct(grant)
    })
    this.server = new OrchestrationBridgeServer({
      grants: this.grants,
      callTool: (...call) => operations.call(...call),
      enabled: async () => (await this.policy()).enabled
    })
    // Every call reads the file too; this closes an open question as soon as it is switched off.
    watchFile(
      deps.policyFile,
      { interval: POLICY_POLL_MS, persistent: false },
      this.onPolicyWritten
    )
  }

  async offers(record: AgentSessionRecord, workspacePath: string): Promise<boolean> {
    const at = { workspacePath, workspacesRoot: this.deps.workspacesRoot() }
    return (await rulesFor(await this.policy(), at)).length > 0 && this.isPersonsOwnChat(record)
  }

  async serverFor(record: AgentSessionRecord, workspacePath: string): Promise<BotToolServer> {
    const realPath = await realPathOf(workspacePath)
    if (realPath === null) {
      throw new Error('The workspace folder is gone')
    }
    await this.server.listen()
    if (!(await this.policy()).enabled) {
      throw new Error('The bridge was switched off')
    }
    const { grant, token } = this.grants.mint({
      sessionId: record.sessionId,
      workspacePath: realPath,
      launchFence: record.lease.runtimeFence
    })
    return {
      name: ORCHESTRATION_BRIDGE_SERVER_NAME,
      url: await this.server.urlFor(grant.id),
      transport: 'http',
      headers: { authorization: `Bearer ${token}` }
    }
  }

  isServing(): boolean {
    return this.grants.any()
  }

  revokeSession(sessionId: string, throughFence?: number): void {
    this.grants.revokeSession(sessionId, throughFence)
  }

  async dispose(): Promise<void> {
    unwatchFile(this.deps.policyFile, this.onPolicyWritten)
    this.grants.revokeAll()
    await this.server.close()
  }

  private async policy(): Promise<OrchestrationBridgePolicy> {
    const policy = await readOrchestrationBridgePolicy(this.deps.policyFile)
    if (!policy.enabled) {
      this.grants.revokeAll()
    }
    return policy
  }

  private assertMayAct(grant: OrchestrationBridgeGrant): void {
    const record = getStructuredAgentSessionHost()?.deps.store.getRecord(grant.sessionId) ?? null
    if (record && record.lease.runtimeFence !== grant.launchFence) {
      this.grants.revokeSession(grant.sessionId, grant.launchFence)
    }
    if (
      grant.revoked ||
      !record ||
      !agentSessionLeaseAdmitsWriter(record.lease) ||
      !this.isPersonsOwnChat(record)
    ) {
      throw new BridgeRefusal('session_not_live', 'This chat may not message bots right now.')
    }
  }

  /** Not a bot's chat, an orchestration worker's, an automation run's, or one on another host. */
  private isPersonsOwnChat(record: AgentSessionRecord): boolean {
    const { runtime } = this.deps
    const db = runtime.getOrchestrationDb()
    return (
      record.location.executionHostId === 'local' &&
      !record.location.wslDistro &&
      botOfSession(runtime.bots, record.sessionId) === null &&
      !isStructuredWorkerChat(db, record) &&
      !structuredChatHasActiveDispatch(db, record.sessionId) &&
      !runtime.listAutomationRuns().some((run) => run.chatSessionId === record.sessionId)
    )
  }
}
