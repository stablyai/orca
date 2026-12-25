import { hostWorkerTurnStopDeps } from '../orchestration/workers/turn-stops/worker-turn-stop-host-deps'
import { CrewChanges } from '../orchestration/crew/crew-changes'
import { CrewDatabaseWatch } from '../orchestration/crew/crew-database-watch'
import { OrchestrationStructuredMailboxPointerDelivery } from '../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-delivery'
import { createStructuredMailboxPointerHost } from '../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { localOrchestrationCliCommand } from '../orchestration/workers/launch/orchestration-cli-command'
import { RuntimeOrchestrationSenderNames } from '../orchestration/mailbox/senders/runtime-orchestration-sender-names'
import { isStructuredWorkerHandle } from '../../../shared/orchestration/workers/structured-worker-handle'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import { resolveStructuredWorkerAuthority } from '../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { RuntimeWorkspaceCatalog } from '../workspaces/catalog/runtime-workspace-catalog'
import * as LazyTerminalIo from './lazy-runtime-terminal-io'
import type { LegacyWorkerTerminalRecoveryPlan } from '../orchestration/terminal-authority/release/orchestration-legacy-worker-terminal-recovery'
import type { TerminalWorkerRestartResume } from '../orchestration/workers/restart-resume/terminal-worker-restart-resume'
import type { RuntimeNotifier } from '../client/events/runtime-notifier-contract'
import { RuntimeClientEventBus } from '../client/events/runtime-client-event-bus'
import { RuntimeNativeChatDraftResolutions } from '../agent-session/launch/runtime-native-chat-draft-resolutions'
import { RuntimeWorktreeLifecycleEvents } from '../workspaces/lifecycle/runtime-worktree-lifecycle-events'
import type { RuntimeWorktreeLifecycleEvent } from '../workspaces/lifecycle/worktree-lifecycle-event'
import { RuntimeBrowserHostBindings } from '../browser/installation/runtime-browser-host-bindings'
import { RuntimeEmulatorBinding } from '../emulator/runtime-emulator-binding'
import { createRuntimeAgentProjections } from './runtime-agent-projections'
import { RuntimeManagedWorktreeQueries } from '../workspaces/catalog/runtime-managed-worktree-queries'
import type { RuntimePtyForegroundAgent } from '../terminal/lifecycle/runtime-pty-foreground-agent'
import { OpenCodeRunLifetimeStatus } from '../terminal/output/opencode-run-lifetime-status'
import { readLocalPtyForegroundCommandLine } from '../terminal/lifecycle/local-pty-foreground-command-line'
import { isAgentStatusHooksEnabledForAgent } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { RuntimeTerminalAgentStatusQuery } from '../terminal/query/runtime-terminal-agent-status-query'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { SleptAgentPanes } from '../orchestration/mailbox/routing/slept-agent-panes'
import type { SleptLeafHandles } from '../session-graph/slept-leaf-handles'
import { OrchestrationMailboxOwner } from '../orchestration/mailbox/routing/mailbox-owner'
import { OrchestrationMailboxDeliveryTarget } from '../orchestration/mailbox/routing/mailbox-delivery-target'
import { OrchestrationMailboxPointerDelivery } from '../orchestration/mailbox/terminal-pointer/mailbox-pointer-delivery'
import { OrchestrationMailboxNotificationCoordinator } from '../orchestration/mailbox/notifications/mailbox-notification-coordinator'
import { RuntimeMessageWaiters } from '../orchestration/mailbox/runtime-message-waiters'
import type { RuntimeMessageWaiter } from '../orchestration/mailbox/runtime-message-waiters'
import type { WorkerTurnStopReportDeps } from '../orchestration/workers/turn-stops/worker-turn-stop-report'
import type { LostWorkerReport } from '../orchestration/terminal-authority/runtime-legacy-worker-terminal-recovery-persistence'
import { terminalLastOutput } from '../terminal/output/tail/terminal-tail-read'
import type { RuntimeSkillCommandOwner } from '../integrations/skill/runtime-skill-command-contract'
import { RuntimeTerminalStreamConsumers } from '../terminal/output/runtime-terminal-stream-consumers'
import { mainListsEveryPane } from '../terminal/surface/main-terminal-surfaces'
import { readIssuedTerminalHandlesFromIdentity } from '../terminal/identity/terminal-issued-handle-reader'
import { structuredMailboxCustody } from '../orchestration/mailbox/routing/structured-session-mail-target'
import { RecentPtyOutputs } from '../terminal/output/recent-pty-outputs'

export abstract class OrcaRuntimeWithStopRequestedPtyIds extends RuntimeWorkspaceCatalog {
  abstract readonly sleptAgents: SleptAgentPanes
  protected abstract readonly sleptLeafHandles: SleptLeafHandles
  protected readonly stopRequestedPtyIds = new Set<string>()

  protected readonly terminalAgentPresence = new LazyTerminalIo.LazyRuntimeTerminalAgentPresence({
    isLiveStructuredAgent: (handle) =>
      Boolean(resolveStructuredWorkerAuthority(handle, this._orchestrationDb)),
    getLivePty: (handle) => this.getLivePtyForHandle(handle)?.pty ?? null,
    getLiveLeaf: (handle) => this.getLiveLeafForHandle(handle).leaf,
    getPrimaryLeaf: (ptyId) => this.getLeavesForPty(ptyId)[0] ?? null,
    getTrackedPty: (ptyId) => this.ptysById.get(ptyId) ?? null,
    getTabTitle: (tabId) => this.tabs.get(tabId)?.title?.trim() || null,
    getForegroundProcess: (ptyId) => this.ptyController?.getForegroundProcess(ptyId) ?? null,
    confirmForegroundProcess: (ptyId) =>
      this.ptyController?.confirmForegroundProcess?.(ptyId) ?? null,
    getTitleDisplayClear: (ptyId) => this.terminalTitles.displayClear(ptyId)
  })

  protected notifier: RuntimeNotifier | null = null

  protected readonly clientEvents = new RuntimeClientEventBus({
    makeTitleGateKey: (rawTitle, normalizedTitle) =>
      this.makeDecorativeTitleGateKey(rawTitle, normalizedTitle),
    onConsumerAvailabilityChanged: () => this.terminalSideEffects.refreshConsumerAvailability()
  })

  protected readonly nativeChatDraftResolutions = new RuntimeNativeChatDraftResolutions({
    resolveOwner: (handle) => this.nativeChatLaunchDraftOwner.resolve(handle),
    listMobileSnapshots: () => this.mobileSessionTabsByWorktree,
    setMobileSnapshot: (worktreeId, snapshot) =>
      this.storeMobileSessionSnapshot(worktreeId, snapshot),
    scheduleMobileSnapshot: (worktreeId) => this.sessionTabsPublication.schedule(worktreeId),
    notifyResolved: (owner, resolution, event) => {
      this.notifier?.nativeChatLaunchDraftResolved?.(owner.tabId, resolution, owner.worktreeId)
      this.emitClientEvent(event)
    }
  })

  protected readonly worktreeLifecycleEvents =
    new RuntimeWorktreeLifecycleEvents<RuntimeWorktreeLifecycleEvent>()

  protected readonly browserHostBindings = new RuntimeBrowserHostBindings()

  protected readonly emulatorBinding = new RuntimeEmulatorBinding()

  protected readonly agentProjections = createRuntimeAgentProjections(this, {
    ...this.agentOrchestrationDependencies(),
    hasPublishedScope: (id) => this.mobileSessionTabsByWorktree.has(id),
    issueLeafHandle: (leaf) => this.issueHandle(leaf),
    issuePtyHandle: (pty) => this.issuePtyHandle(pty),
    // Lazy: agentProjections is built before the subclass that owns terminalIdentity.
    ...readIssuedTerminalHandlesFromIdentity(
      () => this.terminalIdentity,
      () => this.runtimeId,
      this
    )
  })

  protected readonly agentOrchestrationProjection = this.agentProjections.orchestration

  protected readonly terminalList = new LazyTerminalIo.LazyRuntimeTerminalList({
    getGraphEpoch: () => (this.graphStatus === 'ready' ? this.rendererGraphEpoch : null),
    assertGraphEpoch: (epoch) => this.graphAuthority.assertStableReady(epoch),
    getExplicitWorktreeId: (selector) => this.getExplicitSessionWorktreeIdSelector(selector),
    getResolvedCache: () => this.resolvedWorktrees.peek(),
    buildWorktreeFromId: (worktreeId) => this.worktreeCatalog.fromId(worktreeId),
    resolveWorktree: (selector) => this.resolveWorkspaceSelector(selector),
    listKnownWorktrees: (worktreeId, target) =>
      this.worktreeCatalog.knownForTarget(worktreeId, target),
    getWorktreeMap: () => this.getResolvedWorktreeMap(),
    refreshPtys: (worktrees, targetId) =>
      this.refreshPtyWorktreeRecordsWithControllerInventory(worktrees, targetId),
    getPtys: () => this.ptysById.values(),
    getLeaves: () => this.leaves.values(),
    buildLeafSummary: (leaf, worktrees, livePtyIds) =>
      this.buildTerminalSummary(leaf, worktrees, livePtyIds),
    buildPtySummary: (pty, worktrees) => this.buildPtyTerminalSummary(pty, worktrees),
    alternateScreenGridPreview: (ptyId, preview) =>
      this.terminalScreens.alternateScreenGridPreview(ptyId, preview),
    getSnapshots: () => this.mobileSessionTabsByWorktree,
    getTabTitle: (tabId) => this.tabs.get(tabId)?.title ?? null,
    getTopologyRevision: (worktreeId) => this.getTerminalTopologyRevision(worktreeId),
    buildHostScope: (targetWorktreeId, terminals, worktrees, queriedHostIds) =>
      this.terminalHostScope.build(targetWorktreeId, terminals, worktrees, queriedHostIds),
    isSleptAgentLeaf: (leaf) => this.sleptAgents.isSlept(leaf),
    unmountedSleptAgents: (worktreeId, handles) =>
      this.sleptAgents.listUnmounted(worktreeId, handles),
    listsEveryPane: (id) => mainListsEveryPane(this, id)
  })

  protected readonly managedWorktreeQueries = new RuntimeManagedWorktreeQueries({
    getStore: () => this.store,
    listResolved: () => this.listResolvedWorktrees(),
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    selectRepos: (selector) => this.workspaceSelectors.selectRepos(selector),
    // listDetected prunes metadata, so its scans carry the pre-scan hygiene claim.
    scanRepo: (repo) => this.worktreeCatalog.listRepo(repo, undefined, { claimsHygiene: true }),
    listKnownHostIds: () => this.terminalHostScope.knownHostIds()
  })

  protected abstract readonly ptyForegroundAgent: RuntimePtyForegroundAgent

  protected readonly openCodeRunLifetime = new OpenCodeRunLifetimeStatus({
    isStopping: (ptyId) =>
      this.intentionalPtyStops
        .claimExit(ptyId, this.ptysById.get(ptyId)?.incarnationId)
        .includes('reversible'),
    isObservablePty: (ptyId) => {
      const pty = this.ptysById.get(ptyId)
      // SSH/WSL foregrounds belong to the host/guest, not this process.
      return !!pty && !pty.connectionId && !pty.wslDistro && !this.wslDistroByPtyId.has(ptyId)
    },
    isStatusEnabled: (agent) =>
      isAgentStatusHooksEnabledForAgent(this.store?.getSettings?.(), agent),
    readForegroundProcessName: async (ptyId) => {
      const read = await this.ptyForegroundAgent.read(ptyId)
      return read?.available ? read.process : null
    },
    readForegroundCommandLine: (ptyId, foregroundProcess) =>
      readLocalPtyForegroundCommandLine(ptyId, foregroundProcess),
    // Renderer command-finished can drop unchanged status rows; publish Done after that fact.
    publish: (ptyId, payload, yieldsToHookSince) =>
      this.terminalSideEffects.runAfterPending(ptyId, () =>
        this.emitTerminalAgentStatusEvents(
          ptyId,
          { payloads: [payload] },
          { origin: 'process', yieldsToHookSince }
        )
      ),
    now: () => Date.now()
  })

  protected readonly terminalAgentStatus = new RuntimeTerminalAgentStatusQuery({
    getController: () => this.ptyController,
    getLivePty: (handle) => this.getLivePtyForHandle(handle),
    getLiveLeaf: (handle) => this.getLiveLeafForHandle(handle),
    getPrimaryLeaf: (ptyId) => this.getPrimaryLeafForPty(ptyId),
    getTabTitle: (tabId) => this.tabs.get(tabId)?.title ?? null,
    getExplicitStatus: (handle, ptyId) => this.getFreshExplicitAgentStatusForHandle(handle, ptyId),
    getLifecycleStatus: (ptyId) => this.agentPromptLifecycles.get(ptyId),
    isRunning: (handle, options) => this.isTerminalRunningAgent(handle, options),
    getTitleDisplayClear: (ptyId) => this.terminalTitles.displayClear(ptyId),
    flushPendingBlockedStamp: (ptyId) => this.waitBlockedChecks.flushPending(ptyId),
    readScreenClearingBlockedTail: (id, tail) => this.readScreenClearingBlockedTailForPty(id, tail)
  })

  readonly crewChanges = new CrewChanges()
  // Here because the database can bind while an outer class is still constructing.
  protected readonly crewDatabaseWatch = new CrewDatabaseWatch(this.crewChanges)
  /** Hook rows whose clocks moved with no row change (repeated waits); only crew reads note them. */
  readonly crewStatusFreshness = new CrewChanges()
  protected abstract _orchestrationDb: OrchestrationDb | null

  protected getOrchestrationDbIfAvailable(): OrchestrationDb | null {
    return this._orchestrationDb
  }

  protected readonly orchestrationMailboxOwner = new OrchestrationMailboxOwner({
    getDb: () => this._orchestrationDb,
    getTerminal: (ptyId) => this.mailboxTerminals.forPty(ptyId),
    getTerminalProcessIncarnation: (handle) => this.getTerminalProcessIncarnation(handle),
    onRoutedMessageTypes: (mailboxHandle, types) =>
      this.messageWaiters.notifyRouted(mailboxHandle, types),
    onForeignMailboxRouted: (mailboxHandle, messageType) =>
      this.notifyMessageArrived(mailboxHandle, messageType)
  })

  protected readonly orchestrationMailboxDeliveryTarget = new OrchestrationMailboxDeliveryTarget({
    getDb: () => this._orchestrationDb,
    getMailboxTerminalForPaneKey: (paneKey) => this.mailboxTerminals.forPaneKey(paneKey),
    getTerminalForHandle: (handle) => this.mailboxTerminals.forHandle(handle),
    hasTerminalHandle: (handle) => this.hasMailboxTerminalHandle(handle),
    isStructuredSessionOwner: (handle) =>
      isStructuredWorkerHandle(handle) || handle.startsWith(ORCA_SESSION_ADDRESS_PREFIX),
    canProbePtyLiveness: () => Boolean(this.ptyController?.probePtyLiveness),
    controllerKnowsPtyIsLive: (ptyId) => this.leafPtyAbsence.controllerKnowsPtyIsLive(ptyId),
    isLeafPtyProvenAbsent: (ptyId) => this.leafPtyAbsence.isProvenAbsent(ptyId),
    foregroundShellProbe: (ptyId) => this.mailForeground.shellProbe(ptyId)
  })

  protected readonly orchestrationMailboxPointerDelivery = new OrchestrationMailboxPointerDelivery({
    wakeSleepingRecipient: this.requestSleptMailboxWake.bind(this),
    mailboxOwner: this.orchestrationMailboxOwner,
    deliveryTarget: this.orchestrationMailboxDeliveryTarget,
    getDb: () => this._orchestrationDb,
    getTerminal: (ptyId) => this.mailboxTerminals.forPty(ptyId),
    isAgentSettledForDelivery: this.checkDeliverySettledAndArmRecheck.bind(this),
    isPtyAwaitingUserInput: (ptyId) => this.terminalInputHolds.isAwaitingUserInput(ptyId),
    getMessageWaiters: (mailboxHandle) => this.messageWaiters.get(mailboxHandle),
    getCliCommand: (terminalHandle) =>
      this.getTerminalOrchestrationCliTarget(terminalHandle).cliCommand,
    resolveSubmitTarget: (ptyId) => this.resolveOrchestrationPointerSubmitTarget(ptyId),
    isLeafPtyProvenAbsent: (ptyId) => this.leafPtyAbsence.isProvenAbsent(ptyId),
    redriveMailbox: this.deliverPendingMessagesForHandle.bind(this),
    ...this.orchestrationPointerPty()
  })

  protected readonly orchestrationStructuredMailboxPointerDelivery =
    new OrchestrationStructuredMailboxPointerDelivery<RuntimeMessageWaiter>({
      getDb: () => this._orchestrationDb,
      getMessageWaiters: (mailboxHandle) => this.messageWaiters.get(mailboxHandle),
      resolveStructuredTarget: (handle) => this.resolveStructuredMailboxTarget(handle),
      redeliver: (handle) => this.deliverPendingMessagesForHandle(handle),
      escalationAdmission: (...args) => this.orchestrationMailboxNotifications.escalation(...args),
      getCliCommand: localOrchestrationCliCommand,
      replyFollowUp: (db, m, s) => this.structuredMailReplyFollowUp?.(db, m, s),
      reportItem: (db, m) => this.structuredMailReportItem?.(db, m) ?? Promise.resolve(null),
      itemOwner: (m) => this.structuredMailItemOwner?.(m) ?? null,
      conversationPlace: (sessionId, from) => this.chatConversationPlace?.(sessionId, from) ?? null,
      senderSnapshotReader: () => this.orchestrationSenderNames.snapshotReader(),
      senderSnapshot: (party, reportedDispatchId, recorded) =>
        this.orchestrationSenderNames.snapshotOf(party, reportedDispatchId, recorded),
      host: createStructuredMailboxPointerHost(this.structuredMailOwner?.())
    })

  readonly orchestrationSenderNames = new RuntimeOrchestrationSenderNames({
    getHostScope: (id) =>
      JSON.stringify(this.getOrchestrationDispatchAuthority(id)?.hostScope || undefined) ?? null,
    getProcessIncarnation: (handle) => this.getTerminalProcessIncarnation(handle),
    getDb: () => this._orchestrationDb,
    getHandleRecord: (handle) => this.handles.get(handle),
    getPtyAgents: (ptyId) => this.ptysById.get(ptyId),
    getTerminalPaneKey: (handle) => this.getTerminalPaneKey(handle),
    getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
    getStore: () => this.store,
    getAgentStatusSnapshot: () => this.getAgentStatusSnapshotFn?.() ?? [],
    getAgentStatusSnapshotForPane: (paneKey) => this.getAgentStatusSnapshotForPaneFn?.(paneKey),
    getTrackedTitle: (ptyId) => this.terminalTitles.display(ptyId)
  })

  protected readonly orchestrationMailboxNotifications =
    new OrchestrationMailboxNotificationCoordinator<RuntimeMessageWaiter>({
      mailboxOwner: this.orchestrationMailboxOwner,
      pointerDelivery: this.orchestrationMailboxPointerDelivery,
      structuredPointerDelivery: this.orchestrationStructuredMailboxPointerDelivery,
      getDb: () => this._orchestrationDb,
      getTerminalForHandle: (handle) => this.mailboxTerminals.forHandle(handle),
      getPaneKeyForHandle: (handle) => {
        const record = this.handles.get(handle)
        return record ? `${record.tabId}:${record.leafId}` : undefined
      },
      getMessageWaiters: (mailboxHandle) => this.messageWaiters.get(mailboxHandle),
      hasTerminalHandle: (handle) => this.hasMailboxTerminalHandle(handle),
      deliverForHandle: (...mail) => this.deliverPendingMessagesForHandle(...mail),
      notifyMessageArrived: (...mail) => this.notifyMessageArrived(...mail),
      resolveMessageWaiters: (waiters) => this.messageWaiters.resolveNotified(waiters),
      repointScheduler: this.mailPointerRepointScheduler
    })

  protected readonly messageWaiters = new RuntimeMessageWaiters()

  protected readonly workerTurnStopReportDeps: WorkerTurnStopReportDeps = {
    getDb: () => this._orchestrationDb,
    isWaitingForMail: (mailbox) => this.messageWaiters.has(mailbox),
    notify: (...mail) => this.orchestrationMailboxNotifications.notifyWorkerReport(...mail),
    retryGoneReport: (id, retry) => this.mailPointerRepointScheduler.retryGoneReport(id, retry),
    isChatMailbox: (mailbox) =>
      typeof structuredMailboxCustody(mailbox, this._orchestrationDb) === 'object',
    liveCoordinator: (mailbox) => {
      const custody = structuredMailboxCustody(mailbox, this._orchestrationDb)
      if (typeof custody === 'object') {
        return custody
      }
      const terminal = this.orchestrationMailboxDeliveryTarget.resolveTerminal(mailbox)
      return terminal && { sessionId: null }
    },
    coordinatorApprovals: () => this.coordinatorApprovalsEnabled(),
    ...hostWorkerTurnStopDeps(() => this.workerTurnStopReportDeps)
  }

  /** This machine's own setting: it runs the worker, so it decides whether an agent may allow its prompts. */
  coordinatorApprovalsEnabled(): boolean {
    return this.store?.getSettings?.()?.orchestrationCoordinatorApprovalsEnabled === true
  }

  /** Resumes terminal workers a reboot or terminal daemon crash took; built where the runtime is whole. */
  protected abstract readonly terminalWorkerRestartResume: TerminalWorkerRestartResume

  /** Keeps a lost worker's Dispatch for its restart resume; false leaves today's outcome. */
  /** Today's lost-worker outcome for an offered or resumed worker, read from its Dispatch. */
  protected abstract failLostRestartWorker(dispatchId: string): void
  protected abstract holdLostWorkerForRestartResume(
    candidate: LegacyWorkerTerminalRecoveryPlan['candidates'][number]
  ): boolean

  protected readonly lostWorkerReport: LostWorkerReport = {
    reportDeps: this.workerTurnStopReportDeps,
    lastOutput: async (ptyId) =>
      terminalLastOutput(this.ptysById.get(ptyId)) ??
      (await LazyTerminalIo.loadTerminalHistoryLastOutput(ptyId))
  }

  protected readonly skillCommands!: RuntimeSkillCommandOwner

  protected readonly terminalStreamConsumers = new RuntimeTerminalStreamConsumers()

  // Replay bounded startup bytes when draft paste subscribes after the ready marker.
  protected readonly recentPtyOutputs = new RecentPtyOutputs()

  // A fresh launch's pending composer watch; submits await it, and it is dropped once settled.
  protected launchComposerReadyByPtyId = new Map<string, Promise<boolean>>()

  protected setupCompletionTokenByPtyId = new Map<string, string>()
}
