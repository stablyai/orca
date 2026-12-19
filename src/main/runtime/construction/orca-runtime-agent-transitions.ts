import { watchHookRowsForCrews } from '../orchestration/crew/crew-changes'
import type { PairedDeviceAccountLookup } from '../rpc/server/pairing/device-entry'
import { worktreesUnderHomes } from '../../bots/bot-handed-workspaces'
import { forgetPairedReads } from '../../bots/bot-paired-handed-agents'
import type { SlackMirror } from '../../external-conversations/slack-mirror'
import type { AdmittedMessage } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { botChatTakingMail } from '../rpc/methods/bots-chats'
import { watchMovedWorkerResumeSessions } from '../rpc/methods/orchestration/worker/follow-up/worker-resume-session-capture'
import { AgentTransitionDetector } from '../../agent-hooks/observations/agent-transition-detector'
import {
  followAgentPhasesForBots,
  followWorktreeLifecycleForBots
} from '../../bots/bot-change-notices'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import { botsCloudClient } from '../../connector-cloud/bots-cloud-client'
import type { ConnectorCloudFeature } from '../../../shared/connectors/connector-cloud-contract'
import { cloudTriggerPeopleSearch } from '../../automations/bot-trigger-people'
import type { ExternalConversationSeam } from '../../external-conversations/external-conversation-seam'
import { deferredExternalConversations } from './deferred-external-conversations'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import {
  OrcaRuntimeWithTerminalWorkerRestartResume,
  unrefTimer
} from './orca-runtime-terminal-worker-restart-resume'
import { getRuntimeDesktopSurface } from './runtime-desktop-surface'
import type { AgentStatusStoreView } from '../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { subscribeHookStatusTitles } from '../terminal/layout/hook-status-title-subscription'
import { isAuthoritativeHookTurnEndForAgent } from '../terminal/wait/tui-idle-hook-lane'
import { TerminalWorkerTurnStops } from '../orchestration/workers/turn-stops/terminal-worker-turn-stops'
import { createRuntimeTerminalWorkerApprovals } from '../orchestration/workers/approvals/terminal-worker-approvals'
import type { WorkerTerminalResourceRow } from '../orchestration/terminal-authority/release/worker-terminal-ownership'
import { resolveStructuredWorkerIdentity } from '../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import {
  chatStatusInTurn,
  terminalPhaseInTurn
} from '../orchestration/terminal-authority/release/worker-auto-release-activity'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { WorktreeRowsChanges } from '../client/events/worktree-rows-change-events'
import { readTerminalAgentWorkspaceLabels } from '../push/notifications/terminal-agent-workspace-labels'
import { isOwnerFiled } from '../terminal/records/pty-audience'
import {
  TerminalAgentPhonePush,
  type TerminalAgentWorkspaceLabels
} from '../push/notifications/terminal-agent-phone-push'
import { TerminalUsageLimit } from '../terminal/recovery/terminal-usage-limit'

/** All hosts/builds own transition detection and windowless phone pushes. */
export abstract class OrcaRuntimeWithAgentTransitions extends OrcaRuntimeWithTerminalWorkerRestartResume {
  readonly agentTransitions = new AgentTransitionDetector({
    resolveTabWorktreeId: (tabId) => this.tabs.get(tabId)?.worktreeId,
    subscribeToPtyExit: (ptyId, listener) => this.subscribeToPtyExit(ptyId, listener),
    now: Date.now
  })
  protected readonly terminalUsageLimit = new TerminalUsageLimit({
    isSwitchingEnabled: () => this.store?.getSettings().automaticAccountSwitching === true,
    adapters: () => this.getAutomaticSwitchRuntime().adapters,
    paneMover: () => this.getAutomaticSwitchRuntime().paneMover,
    hostLaunchHome: (provider) => this.resolveStructuredAgentAccountHome(provider, 'read'),
    readHookRow: (paneKey) => this.agentTransitions.latestRow(paneKey),
    phaseOf: (paneKey) => this.agentTransitions.phaseOf(paneKey),
    readCooldowns: (provider) => this.getAutomaticSwitchRuntime().readCooldowns(provider),
    now: Date.now
  })
  protected readonly terminalAgentPhonePush = new TerminalAgentPhonePush({
    // Pending desktop windows seed missed state without announcing it; do not duplicate their phone pushes.
    hasWindow: () =>
      this.authoritativeWindowId === null
        ? this.rendererGraphEpoch === 0
        : this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID,
    readNotificationSettings: () => this.store?.getSettings().notifications,
    readWorkspaceLabels: (worktreeId, paneKey) =>
      this.readTerminalAgentWorkspaceLabels(worktreeId, paneKey),
    isWorkspaceMuted: (worktreeId) => this.isWorkspaceNotificationMuted(worktreeId),
    readBotWorkspacePlace: (id, host) => this.readBotWorkspacePlace(id, host),
    readOrchestration: (paneKey) => this.getAgentStatusOrchestrationContextForPaneKey(paneKey),
    readTerminalTitle: (paneKey) => {
      const pty = this.getPtyRecordForPaneKey(paneKey)
      return pty?.titleDisplayClear?.title ?? pty?.lastOscTitle ?? null
    },
    readHookRow: (paneKey) => this.agentTransitions.latestRow(paneKey),
    translate: (key, fallback) =>
      getRuntimeDesktopSurface().translateNotification?.(key, fallback) ?? fallback,
    dispatch: (event) => this.mobileNotifications.dispatch(event),
    onClientEvent: (listener, options) => this.onClientEvent(listener, options),
    setTimer: unrefTimer,
    now: Date.now
  })
  private readonly terminalWorkerResolution = {
    getDb: () => this.workerTurnStopReportDeps.getDb(),
    getHandle: (paneKey: string) => this.getTerminalHandleForPaneKey(paneKey),
    getProcessIncarnation: (handle: string) => this.getTerminalProcessIncarnation(handle)
  }
  /** Terminal workers' waiting permission prompts, answerable by their coordinator. */
  readonly terminalWorkerApprovals = createRuntimeTerminalWorkerApprovals({
    workerTurnStopReportDeps: this.workerTurnStopReportDeps,
    terminalWorkerResolution: this.terminalWorkerResolution,
    getPtyRecordForPaneKey: (paneKey) => this.getPtyRecordForPaneKey(paneKey),
    readCaughtUpRuledScreen: (ptyId) => this.readCurrentTrustedScreen(ptyId),
    readAgentType: (paneKey) => this.agentTransitions.latestRow(paneKey)?.agentType,
    isPaneWorking: (paneKey) => this.agentTransitions.phaseOf(paneKey) === 'working',
    sendTerminal: (handle, action, options) => this.sendTerminal(handle, action, options),
    setTimer: unrefTimer
  })
  // The execution host observes its own panes, so local, SSH and paired-server workers are all seen.
  protected readonly terminalWorkerTurnStops = new TerminalWorkerTurnStops({
    ...this.workerTurnStopReportDeps,
    ...this.terminalWorkerResolution,
    readHookRow: (paneKey) => this.agentTransitions.latestRow(paneKey),
    awaitLimitSwitch: (paneKey, stateStartedAt) =>
      this.terminalUsageLimit.awaitLimitSwitch(paneKey, stateStartedAt),
    classifyLimit: (row, now) => this.terminalUsageLimit.classifyLimit(row, now),
    setTimer: unrefTimer,
    readScreen: (handle) => this.readTerminal(handle, { screen: true, limit: 15 }),
    takeOpenApproval: (paneKey, dispatchId) =>
      this.terminalWorkerApprovals.takeOpenApproval(paneKey, dispatchId),
    markApprovalReported: (approvalId) => this.terminalWorkerApprovals.markReported(approvalId)
  })

  private readonly externalConversations = deferredExternalConversations(this.store, this)

  // The sidebar feed's activity facts already announce row changes when it is on.
  private readonly worktreeRowsChanges = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? null
    : new WorktreeRowsChanges((event) => this.emitClientEvent(event))

  protected override hasOpenApproval(paneKey?: string): boolean {
    return this.terminalWorkerApprovals.hasOpenApproval(paneKey)
  }
  readonly reconcileHydratedTerminalLimit = (k: string): void =>
    this.terminalUsageLimit.reconcileHydratedPane(k)

  protected onTitleAgentStatusChanged(): void {
    this.worktreeRowsChanges?.changed()
  }

  /** The connector seam; null (no store) refuses every connector call. */
  getExternalConversationSeam(): ExternalConversationSeam | null {
    return this.externalConversations.current()
  }

  /** A bot thread in this chat is no longer new: the owner opened the chat, or a run owns it. */
  readonly markBotThreadSeen = this.externalConversations.threadSeen

  /** The bot whose home a worktree is, or whose home it sits under (its agents work for that bot). */
  private botOfWorkspace(worktreeId: string): string | null {
    const homes = new Map<string, string>(
      this.bots.list().map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot.id])
    )
    const home = homes.get(worktreeId)
    if (home) {
      return home
    }
    const handed = worktreesUnderHomes(this.store?.getAllWorkspaceLineage?.() ?? {}, [
      ...homes.keys()
    ])
    for (const [homeKey, ids] of handed) {
      if (ids.has(worktreeId)) {
        return homes.get(homeKey) ?? null
      }
    }
    return null
  }

  onChatMessageAdmitted(message: AdmittedMessage): void {
    this.externalConversations.current()?.messageAdmitted(message)
  }

  /** Posts the owner's Orca-typed messages to their bot chats' Slack threads; null without a store. */
  getSlackMirror(): SlackMirror | null {
    return this.externalConversations.slackMirror()
  }

  /** A bot's new thread shows in its Activity without waiting for an agent to start. */
  onConversationLinked(): void {
    this.botChangeNotices.changed({ kinds: ['threads'] })
  }

  /** A Slack conversation link was dropped or reassigned: retire open Slack cards by original cycle. */
  onConversationUnlinked(dropped: { source: string; externalId: string; botId?: string }): void {
    void this.botItems.slackDrain?.onUnlinked(dropped)
  }

  private connectorCloud: ConnectorCloud | null = null

  declare protected readonly getPairedDeviceAccountFn: PairedDeviceAccountLookup

  /** The Orca account a paired device says it is signed in to; null when it named none. */
  readonly pairedDeviceAccount: PairedDeviceAccountLookup = (...args) =>
    this.getPairedDeviceAccountFn(...args)

  /** The desktop's link to the Orca Cloud connector; null in `orca serve` and in builds without cloud auth. */
  getConnectorCloud(): ConnectorCloud | null {
    return this.connectorCloud
  }

  setConnectorCloud(cloud: ConnectorCloud | null): void {
    this.connectorCloud = cloud
    this.automation.takesThreadReplies = () => cloud?.takesThreadReplies() ?? false
    this.automation.placeRefs = () => cloud?.refResolver() ?? null
    this.automation.triggerPeople = (bot) =>
      cloud?.cloudFeatures()?.has('triggers.people' satisfies ConnectorCloudFeature)
        ? cloudTriggerPeopleSearch(botsCloudClient(cloud), bot)
        : null
    const takes = (feature: ConnectorCloudFeature) => cloud?.cloudFeatures()?.has(feature) ?? false
    this.automation.cloudTriggers = () => ({
      own: takes('triggers.own'),
      github2: takes('triggers.github2'),
      workflows: takes('triggers.workflows'),
      ciFinished: takes('triggers.ci_finished'),
      except: takes('triggers.except'),
      project: takes('triggers.project')
    })
  }

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithTerminalWorkerRestartResume>) {
    super(...args)
    this.servedOrcaProfileId = args[2]?.servedOrcaProfileId ?? null
    this.automation.botChat = (bot, id) => botChatTakingMail(this, bot, id)
    // Subscribe before phone push and worker turn-stops so in-flight switches register synchronously.
    this.agentTransitions.subscribe((change) => this.terminalUsageLimit.observe(change))
    this.agentTransitions.subscribeHostLists((change) =>
      this.terminalAgentPhonePush.observe(change)
    )
    followAgentPhasesForBots(this.agentTransitions, this.botChangeNotices, {
      hasBots: () => this.bots.list().length > 0,
      botOfWorkspace: (worktreeId) => this.botOfWorkspace(worktreeId),
      botOfPane: (paneKey) => {
        const index = this.botChatTreeIndex
        const byPane = index?.botOfPane(paneKey)
        if (byPane) {
          return byPane
        }
        // A worker pane's Dispatch names its bot once the index has placed it.
        const dispatchId = this.getAgentStatusOrchestrationContextForPaneKey(paneKey)?.dispatchId
        return dispatchId ? (index?.botOfDispatch(dispatchId) ?? null) : null
      },
      groupRoomOf: (sessionId) => this.botSessions.groupRoomOf(sessionId)?.group.id ?? null,
      workerPane: (paneKey) =>
        this.getAgentStatusOrchestrationContextForPaneKey(paneKey) !== undefined,
      readEveryBot: () => this.botChatTreeIndex?.readEveryBot() !== false
    })
    // A paired computer that comes back is asked again at once, not after its unreachable backoff.
    this.orchestrationEnvironmentTransport?.onEnvironmentVerified?.((environmentId) =>
      forgetPairedReads(this, environmentId)
    )
    followWorktreeLifecycleForBots(
      (listener) => this.onWorktreeLifecycle(listener),
      this.botChangeNotices,
      (worktreeId) => {
        const index = this.botChatTreeIndex
        const find = () => this.botOfWorkspace(worktreeId) ?? index?.botOfWorktree(worktreeId)
        // A bot the index has not read yet may own it: read those once; every bot re-reads if one can't be.
        let botId = find()
        if (!botId && index) {
          if (!index.readEveryBot()) {
            return { kinds: ['workers'] }
          }
          botId = find()
        }
        return botId ? { botIds: [botId], kinds: ['workers'] } : null
      }
    )
    this.agentTransitions.subscribe((change) =>
      this.terminalWorkerApprovals.observePaneChange(change)
    )
    this.agentTransitions.subscribe((change) => this.terminalWorkerTurnStops.observe(change))
    this.agentTransitions.subscribe((change) => this.workerAutoReleaseActivity.observePane(change))
    this.agentTransitions.subscribe((change) => {
      if (change.kind !== 'observed' || (change.phase !== 'done' && change.phase !== 'rest')) {
        return
      }
      const pty = this.getPtyRecordForPaneKey(change.paneKey)
      const row = this.agentTransitions.latestRow(change.paneKey)
      if (
        pty?.connected &&
        isAuthoritativeHookTurnEndForAgent(this.getPaneAgentForTuiIdle(pty.ptyId), row)
      ) {
        this.resolvePtyTuiIdleWaiters(pty, pty.ptyId)
        this.wakePendingMailForPty(pty.ptyId)
      }
    })
    const saveMovedWorkerSessions = watchMovedWorkerResumeSessions(
      this,
      () => this._orchestrationDb
    )
    this.subscribeAgentProviderSessionChangesFn?.((sessions) => {
      try {
        saveMovedWorkerSessions(sessions)
      } catch (error) {
        console.warn('[orchestration] a worker conversation change was not saved', error)
      }
    })
  }

  /** Whether a worker's agent is in a turn now, working or waiting on the user; an automatic close never takes one. */
  isWorkerAgentInTurn(
    resource: Pick<WorkerTerminalResourceRow, 'pane_key' | 'terminal_handle'>
  ): boolean {
    const structured = resolveStructuredWorkerIdentity(
      resource.terminal_handle,
      this._orchestrationDb
    )
    if (structured) {
      return chatStatusInTurn(
        getStructuredAgentSessionHost()?.readStatusSummary(structured.sessionId)?.status
      )
    }
    return (
      resource.pane_key !== null &&
      terminalPhaseInTurn(this.agentTransitions.phaseOf(resource.pane_key))
    )
  }

  /** Attach after higher layers subscribe; also drive generated tab titles. */
  attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    // Attach connector watches at hook-store startup, before any connector call.
    this.externalConversations.current()
    // Before any row is read: each is filed under its terminal's workspace as it arrives.
    store.setHookRowWorkspace?.((row) => this.hookRowWorkspace(row))
    const detachTransitions = this.agentTransitions.attach(store)
    const detachCrew = watchHookRowsForCrews(store, this.crewChanges, this.crewStatusFreshness)
    this.crewChanges.notify(new Set(['status', 'names']))
    // The owner's paired devices hear of the owner's rows alone.
    const detachRows = store.subscribeStatusRowMutations(({ before, after }) => {
      if ([before, after].some((row) => row && isOwnerFiled(row.worktreeId))) {
        this.worktreeRowsChanges?.changed()
      }
    })
    const subscribe = store.subscribeEnrichedStatus?.bind(store)
    const detachTitles = subscribe
      ? subscribeHookStatusTitles({ subscribeEnrichedStatus: subscribe }, this)
      : () => {}
    return () => {
      detachCrew()
      detachRows()
      this.crewChanges.notify(new Set(['status', 'names']))
      detachTitles()
      detachTransitions()
      store.setHookRowWorkspace?.(null)
    }
  }

  private readTerminalAgentWorkspaceLabels(
    worktreeId: string,
    paneKey: string
  ): TerminalAgentWorkspaceLabels {
    const tabId = parsePaneKey(paneKey)?.tabId
    const fallback =
      (tabId ? this.tabs.get(tabId)?.title?.trim() : undefined) ||
      this.agentTransitions.latestRow(paneKey)?.agentType ||
      'workspace'
    const listed = this.resolvedWorktrees.peek()?.worktrees
    return readTerminalAgentWorkspaceLabels(this.store, listed, worktreeId, fallback)
  }
}
