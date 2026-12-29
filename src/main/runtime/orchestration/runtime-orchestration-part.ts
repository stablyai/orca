import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { launchTokenHash } from '#shared/agent-hook-listener/transport/agent-hook-spool'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { FleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { resolveNestedWorkerMaxDepth } from '#shared/orchestration/workers/nested-worker-depth'
import type { RuntimeOrchestrationEnvelope } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { resolveLocalProjectRuntimeForWorktreeId } from '../../workspaces/execution-host/local-project-runtime-resolution'
import { heldLaunchOf } from '../terminal/launch/launch-evidence'
import { ClaudeAgentTeamsService } from '../terminal/agent-teams/claude-agent-teams-service'
import type { TerminalIdentityReadContext } from '../terminal/query/terminal-identity-read-context'
import { AgentOrchestrationReads } from './crew/agent-orchestration-reads'
import { CrewChanges } from './crew/crew-changes'
import { CrewDatabaseWatch } from './crew/crew-database-watch'
import type { RuntimeAgentOrchestrationDependencies } from './crew/runtime-agent-orchestration-projection'
import type { IncrementalConversion } from './db/maintenance/orchestration-db-incremental-conversion'
import { OrchestrationDatabase } from './db/orchestration-database'
import type { OrchestrationDb } from './db/orchestration-db'
import { whenOrchestrationDbClassLoads } from './db/orchestration-db-class'
import { orchestrationDbFile } from './db/orchestration-db-file'
import type {
  OrchestrationEnvironmentCallOptions,
  OrchestrationWorkerServer
} from './federation/environment-transport'
import { LazyRuntimeOrchestrationFederation } from './federation/lazy-runtime-orchestration-federation'
import { structuredMailboxCustody } from './mailbox/routing/structured-session-mail-target'
import type {
  RuntimeOrchestration,
  RuntimeOrchestrationDeps
} from './runtime-orchestration-contract'
import type {
  OrchestrationCompatibilityCallerAuthority,
  OrchestrationCompatibilityTerminalAuthority,
  RestoredOrchestrationAuthorityReceipt
} from './terminal-authority/orchestration-compatibility-authority'
import { OrchestrationSshAttachments } from './terminal-authority/orchestration-ssh-attachments'
import { getWorkerTerminalAutoReleaseScheduler } from './terminal-authority/release/worker-terminal-auto-release-scheduler'
import { retireOrchestrationAuthorityAbsentFromInventory } from './terminal-authority/runtime-restored-orchestration-authority-sweep'
import {
  askerStillRuns,
  takeBackAnswersAfterInventory,
  type AskerReaders
} from './owner-answers/owner-answer-askers'
import type { AnsweredAsker } from './db/owner-messages/owner-answer-withdrawal'
import {
  recheckEndedProcessAskers,
  takeBackAnswersOfFinishedTerminal
} from './owner-answers/asker-process-liveness'
import { StartupWorkerAuthorityRestore } from './terminal-authority/startup-worker-authority-restore'
import { readTerminalDispatchAuthority } from './terminal-authority/terminal-dispatch-authority'
import { retireTerminalLaunchAuthority } from './terminal-authority/terminal-launch-authority-retirement'
import { OrchestrationCallerVerifier } from './terminal-authority/verify-orchestration-compatibility-caller'
import { ownerMessageRetentionDays } from '#shared/owner-messages/owner-message'
import { closeOrphanedTerminalApprovals } from './workers/approvals/terminal-approval-orphans'
import {
  resolveRuntimeTerminalOrchestrationCliTarget,
  type OrchestrationCliTarget
} from './workers/launch/orchestration-cli-command'
import { disposeStrandedWorkerMailMonitor } from './workers/reports/unread-worker-mail-bounce'

const ASKER_RECHECK_GAP_MS = 10_000

export class RuntimeOrchestrationPart implements RuntimeOrchestration {
  readonly crewChanges = new CrewChanges()
  readonly crewDatabaseWatch = new CrewDatabaseWatch(this.crewChanges)
  readonly crewStatusFreshness = new CrewChanges()
  readonly claudeAgentTeams = new ClaudeAgentTeamsService()
  readonly startupWorkerAuthority = new StartupWorkerAuthorityRestore()
  readonly orchestrationSshAttachments = new OrchestrationSshAttachments(() =>
    this.crewChanges.notify()
  )
  readonly orchestrationFederation: LazyRuntimeOrchestrationFederation
  readonly orchestrationDatabase = new OrchestrationDatabase({
    path: () => this.orchestrationDbPath(),
    liveness: {
      isLiveHandle: (handle) => this.isLiveOrchestrationHandle(handle),
      isLivePane: (paneKey) => this.deps.records().hasLiveTerminalForPaneKey(paneKey),
      waitedMailboxes: () => this.deps.input().messageWaiters.map.keys()
    },
    getItemDispatchHolds: () => this.deps.bots().botItemDispatchHolds,
    ownerMessageRetention: {
      days: () => {
        const settings = this.deps.host.store?.getSettings?.()
        return settings
          ? ownerMessageRetentionDays(settings.ownerMessageArchiveRetentionDays)
          : null
      },
      deleted: () => this.deps.events().notifyOwnerMessagesChanged()
    },
    startServices: (db) => this.startDatabaseServices(db),
    stopDelivery: () => this.stopDatabaseDelivery(),
    releaseForConversion: () => this.releaseDatabaseTimers()
  })

  /** What a terminal restored after a restart was allowed to do, until its process is seen again or gone. */
  private readonly restoredOrchestrationAuthorityByPtyId = new Map<
    string,
    RestoredOrchestrationAuthorityReceipt
  >()
  readonly orchestrationCallerVerifier = new OrchestrationCallerVerifier({
    getDispatchAuthority: (handle) => this.getOrchestrationDispatchAuthority(handle),
    attestHookAuthority: (claim) =>
      this.deps.host.inputs.attestAgentHookCompatibilityAuthority?.(claim) ?? null,
    paneOf: (pty) => this.deps.records().paneOfPty(pty),
    heldLaunchTokenHash: (ptyId) =>
      launchTokenHash(heldLaunchOf(this.deps.records().ptysById.get(ptyId))?.token),
    restoredAuthorityByPtyId: this.restoredOrchestrationAuthorityByPtyId,
    sshTerminals: this.orchestrationSshAttachments.terminals,
    sshAttachments: this.orchestrationSshAttachments.attachments
  })
  private readonly askerReaders: AskerReaders = {
    confirmAgent: (...args) => this.orchestrationCallerVerifier.confirmAgent(...args),
    handleForPane: (paneKey) => this.deps.records().getTerminalHandleForPaneKey(paneKey)
  }
  private readonly agentReads: AgentOrchestrationReads

  constructor(private readonly deps: RuntimeOrchestrationDeps) {
    const { service, inputs } = deps.host
    this.orchestrationFederation = new LazyRuntimeOrchestrationFederation(
      service,
      inputs.orchestrationEnvironmentTransport
    )
    this.agentReads = new AgentOrchestrationReads({
      ...deps,
      openedDb: () => this.openedDb,
      dispatchAuthority: (handle, context) =>
        this.getOrchestrationDispatchAuthority(handle, context)
    })
  }

  get openedDb(): OrchestrationDb | null {
    return this.orchestrationDatabase.current
  }

  getOrchestrationDb(): OrchestrationDb {
    return this.orchestrationDatabase.open()
  }

  getExistingOrchestrationDb(): OrchestrationDb | null {
    return this.orchestrationDatabase.openExisting()
  }

  /** Receipt-only access: opens the handle without starting maintenance timers or orchestration recovery. */
  getOrchestrationDbForReceipts(): OrchestrationDb {
    return this.orchestrationDatabase.openForReceipts()
  }

  getExistingOrchestrationDbForReceipts(): OrchestrationDb | null {
    return this.orchestrationDatabase.openExistingForReceipts()
  }

  withOrchestrationDb(write: (db: OrchestrationDb) => void): void {
    whenOrchestrationDbClassLoads(() => write(this.getOrchestrationDb()))
  }

  orchestrationDbPath(): string {
    return orchestrationDbFile(getAppEnvironment().getPath('userData'))
  }

  /** Desktop only: only the desktop quit converts the file. */
  allowOrchestrationDbConversion(): void {
    this.orchestrationDatabase.allowConversion()
  }

  maintainOrchestrationDbForQuit(convert: boolean): Promise<IncrementalConversion> {
    return this.orchestrationDatabase.maintainForQuit(convert)
  }

  getNestedWorkerMaxDepth(): number {
    return resolveNestedWorkerMaxDepth({
      nestedWorkerMaxDepth: this.deps.host.store?.getSettings?.()?.nestedWorkerMaxDepth
    })
  }

  coordinatorApprovalsEnabled(): boolean {
    return this.deps.host.store?.getSettings?.()?.orchestrationCoordinatorApprovalsEnabled === true
  }

  /** Whether the pairing store still holds this server; true when there is no store to ask. */
  async isOrchestrationEnvironmentPaired(environmentId: string): Promise<boolean> {
    const transport = this.deps.host.inputs.orchestrationEnvironmentTransport
    return (await transport?.hasEnvironment?.(environmentId)) !== false
  }

  async resolveOrchestrationWorkerServer(selector: string): Promise<OrchestrationWorkerServer> {
    return await this.orchestrationFederation.resolveWorkerServer(selector)
  }

  listOrchestrationWorkerServers(): Promise<readonly { environmentId: string; name: string }[]> {
    return this.orchestrationFederation.listWorkerServers()
  }

  callOrchestrationWorkerServer<Method extends TypedReplyMethod>(
    selector: string,
    method: Method,
    params: RpcSendParams<Method>,
    timeoutMs?: number,
    envelope?: RuntimeOrchestrationEnvelope,
    internal?: OrchestrationEnvironmentCallOptions
  ): Promise<RpcResultByMethod[Method]>
  callOrchestrationWorkerServer(
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    envelope?: RuntimeOrchestrationEnvelope,
    internal?: OrchestrationEnvironmentCallOptions
  ): Promise<unknown>
  callOrchestrationWorkerServer(
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    envelope?: RuntimeOrchestrationEnvelope,
    internal?: OrchestrationEnvironmentCallOptions
  ): Promise<unknown> {
    return this.orchestrationFederation.callWorkerServer(
      selector,
      method,
      params,
      timeoutMs,
      envelope,
      internal
    )
  }

  async syncOrchestrationFederatedDispatch(dispatchId: string): Promise<void> {
    await this.orchestrationFederation.syncDispatch(dispatchId)
  }

  syncOrchestrationFederatedDispatchAfterCurrent(dispatchId: string): Promise<void> {
    return this.orchestrationFederation.syncDispatchAfterCurrent(dispatchId)
  }

  ensureOrchestrationFederationRelay(runId?: string, options?: { keepAwake?: boolean }): void {
    this.orchestrationFederation.ensureRelay(runId, options)
    this.deps.mail().ensureOrchestrationPeerMailRelay()
  }

  stopOrchestrationFederationRelay(): void {
    this.orchestrationFederation.stopRelay()
    this.deps.mail().stopOrchestrationPeerMailRelay()
  }

  verifyOrchestrationCompatibilityCaller(
    evidence: OrchestrationCompatibilityEvidence | null | undefined,
    options?: { currentRuntimeLaunchSufficient?: boolean }
  ): OrchestrationCompatibilityCallerAuthority | null {
    return this.orchestrationCallerVerifier.verify(evidence, options)
  }

  getOrchestrationCompatibilityHostId(): 'local' {
    return 'local'
  }

  getOrchestrationDispatchAuthority(
    terminalHandle: string,
    context?: TerminalIdentityReadContext
  ): OrchestrationCompatibilityTerminalAuthority | null {
    return readTerminalDispatchAuthority(this.deps, this.openedDb, terminalHandle, context)
  }

  retirePtyAgentLaunchAuthority(
    ptyId: string,
    confirmedExit?: boolean,
    processDeathCertified = false
  ): void {
    retireTerminalLaunchAuthority(this.deps, this, ptyId, confirmedExit)
    takeBackAnswersOfFinishedTerminal(this.openedDb, ptyId, processDeathCertified)
  }

  retireHookAuthority(
    ...args: Parameters<RuntimeOrchestration['retireHookAuthority']>
  ): ReturnType<RuntimeOrchestration['retireHookAuthority']> {
    return this.deps.host.inputs.retireAgentHookCompatibilityAuthority?.(...args)
  }

  restoredAuthorityOf(ptyId: string): RestoredOrchestrationAuthorityReceipt | undefined {
    return this.restoredOrchestrationAuthorityByPtyId.get(ptyId)
  }

  forgetRestoredAuthority(ptyId: string): void {
    this.restoredOrchestrationAuthorityByPtyId.delete(ptyId)
  }

  retireAuthorityAbsentFromInventory(
    inventory: Parameters<RuntimeOrchestration['retireAuthorityAbsentFromInventory']>[0]
  ): void {
    const retired = retireOrchestrationAuthorityAbsentFromInventory(
      this.restoredOrchestrationAuthorityByPtyId,
      inventory
    )
    takeBackAnswersAfterInventory(this.openedDb, this.askerReaders, retired, inventory)
    this.recheckEndedProcessAskers()
  }

  private lastAskerRecheckAt = -Infinity

  askerStillRuns(asker: AnsweredAsker): boolean {
    return askerStillRuns(this.askerReaders, asker)
  }

  recheckEndedProcessAskers(): void {
    const now = performance.now()
    if (now - this.lastAskerRecheckAt >= ASKER_RECHECK_GAP_MS) {
      this.lastAskerRecheckAt = now
      recheckEndedProcessAskers(this.openedDb)
    }
  }

  getTerminalOrchestrationCliTarget(handle: string): OrchestrationCliTarget {
    const { host, records } = this.deps
    return resolveRuntimeTerminalOrchestrationCliTarget(handle, {
      resolvePtyId: (h) =>
        records().getTerminalPtyIdForHandle(h) ?? records().resolveLeafForHandle(h)?.ptyId,
      getPty: (ptyId) => records().ptysById.get(ptyId),
      getProjectRuntime: (pty) =>
        host.store
          ? resolveLocalProjectRuntimeForWorktreeId(host.store, pty.worktreeId)
          : undefined,
      orchestrationDb: this.openedDb
    })
  }

  agentOrchestrationDependencies(
    bound?: Partial<RuntimeAgentOrchestrationDependencies>
  ): RuntimeAgentOrchestrationDependencies {
    return this.agentReads.dependencies(bound)
  }

  getOrchestrationFleetAgentStatusSnapshot(
    context?: TerminalIdentityReadContext,
    rows?: AgentStatusIpcPayload[]
  ): readonly FleetAgentStatusEvidence[] {
    return this.agentReads.fleetStatus(context, rows)
  }

  private startDatabaseServices(db: OrchestrationDb): void {
    this.deps.crew().bindOrchestrationReaders(db)
    // Recover deadlines armed before a restart.
    getWorkerTerminalAutoReleaseScheduler(this.deps.host.service).rearm()
    this.deps.crew().continueRestoredWorkerMail(db)
    // No terminal prompt's hold survives a restart; its card must not stay answerable.
    closeOrphanedTerminalApprovals(db)
  }

  private stopDatabaseDelivery(): void {
    this.deps.mail().restoredMailRedrive.stop()
    this.deps.mail().mailPointerRepointScheduler.clear()
    disposeStrandedWorkerMailMonitor(this.deps.host.key)
  }

  private releaseDatabaseTimers(): void {
    this.deps.mail().restoredMailRedrive.stop()
    this.deps.workers().disposeChatWorkerModelWaits()
    this.deps.workers().releaseUsageLimitStalls()
  }

  /** Whether anyone can still read this mailbox: a waiter, an open terminal or a reachable chat. */
  private isLiveOrchestrationHandle(handle: string): boolean {
    return (
      this.deps.input().messageWaiters.has(handle) ||
      this.deps.mail().orchestrationMailboxDeliveryTarget.reachesOpenTerminal(handle) ||
      structuredMailboxCustody(handle, this.openedDb) !== 'elsewhere'
    )
  }
}
