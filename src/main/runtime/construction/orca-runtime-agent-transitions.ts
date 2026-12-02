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
import { installExternalConversations } from '../../external-conversations/external-conversations-install'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  OrcaRuntimeWithTerminalWorkerRestartResume,
  unrefTimer
} from './orca-runtime-terminal-worker-restart-resume'
import { getRuntimeDesktopSurface } from './runtime-desktop-surface'
import type { AgentStatusStoreView } from '../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { subscribeHookStatusTitles } from '../terminal/layout/hook-status-title-subscription'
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
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { WorktreeRowsChanges } from '../client/events/worktree-rows-change-events'
import {
  TerminalAgentPhonePush,
  type TerminalAgentWorkspaceLabels
} from '../push/notifications/terminal-agent-phone-push'
import { createRuntimeClaudeSessionNameSync } from '../claude-terminal-session-name-sync'
import type { ClaudeTerminalEvidence } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-terminal-interrupt'

/** All hosts/builds own transition detection and windowless phone pushes. */
export abstract class OrcaRuntimeWithAgentTransitions extends OrcaRuntimeWithTerminalWorkerRestartResume {
  readonly agentTransitions = new AgentTransitionDetector({
    resolveTabWorktreeId: (tabId) => this.tabs.get(tabId)?.worktreeId,
    subscribeToPtyExit: (ptyId, listener) => this.subscribeToPtyExit(ptyId, listener),
    now: Date.now
  })
  private readonly terminalAgentPhonePush = new TerminalAgentPhonePush({
    // Pending desktop windows seed missed state without announcing it; do not duplicate their phone pushes.
    hasWindow: () =>
      this.authoritativeWindowId === null
        ? this.rendererGraphEpoch === 0
        : this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID,
    readNotificationSettings: () => this.store?.getSettings().notifications,
    readWorkspaceLabels: (id, pane) => this.readTerminalAgentWorkspaceLabels(id, pane),
    isWorkspaceMuted: (worktreeId) => this.isWorkspaceNotificationMuted(worktreeId),
    readBotWorkspacePlace: (id, host) => this.readBotWorkspacePlace(id, host),
    readOrchestration: (paneKey) => this.getAgentStatusOrchestrationContextForPaneKey(paneKey),
    readTerminalTitle: (paneKey) => this.getPtyRecordForPaneKey(paneKey)?.lastOscTitle ?? null,
    readHookRow: (paneKey) => this.agentTransitions.latestRow(paneKey),
    translate: (k, fb) => getRuntimeDesktopSurface().translateNotification?.(k, fb) ?? fb,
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
    readCaughtUpRuledScreen: (ptyId) => this.readCaughtUpRuledScreen(ptyId),
    readAgentType: (paneKey) => this.agentTransitions.latestRow(paneKey)?.agentType,
    isPaneWorking: (paneKey) => this.agentTransitions.phaseOf(paneKey) === 'working',
    sendKey: (handle, key, beforeWrite) =>
      this.sendTerminal(handle, { text: key }, { inputKind: 'orchestration', beforeWrite }).then(
        (result) => result.accepted,
        () => false
      ),
    setTimer: unrefTimer
  })
  // The execution host observes its own panes, so local, SSH and paired-server workers are all seen.
  protected readonly terminalWorkerTurnStops = new TerminalWorkerTurnStops({
    ...this.workerTurnStopReportDeps,
    ...this.terminalWorkerResolution,
    readHookRow: (paneKey) => this.agentTransitions.latestRow(paneKey),
    setTimer: unrefTimer,
    readScreen: (handle) => this.readTerminal(handle, { screen: true, limit: 15 }),
    takeOpenApproval: (pane, id) => this.terminalWorkerApprovals.takeOpenApproval(pane, id),
    markApprovalReported: (approvalId) => this.terminalWorkerApprovals.markReported(approvalId)
  })

  private readonly externalConversations = installExternalConversations(this.store, this)
  private readonly claudeSessionNames = createRuntimeClaudeSessionNameSync(this, this.store)

  /** A tab named in the window: its Claude pane takes the name as its session name. */
  syncClaudeSessionNameForTab(tabId: string, title: string | null): void {
    this.claudeSessionNames.tabRenamed(tabId, title)
  }

  override async renameTerminal(handle: string, title: string | null) {
    // When main owns the layout, renameTerminalInMainLayout runs applyLayoutCommand, which already syncs.
    const main = ORCA_LAYOUT_OWNER_IS_MAIN
      ? await this.renameTerminalInMainLayout(handle, title)
      : null
    if (main) {
      return main
    }
    const rename = await super.renameTerminal(handle, title)
    if (rename.tabId) {
      this.claudeSessionNames.tabRenamed(rename.tabId, rename.title)
    }
    return rename
  }

  protected override observeClaudeEvidence(pane: string, ev: ClaudeTerminalEvidence): void {
    if (ev.kind === 'title') {
      this.claudeSessionNames.observeTitle(pane, ev.title)
    } else if (ev.kind === 'reset') {
      this.claudeSessionNames.resetPane(pane)
    }
  }

  // The sidebar feed's activity facts already announce row changes when it is on.
  private readonly worktreeRowsChanges = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? null
    : new WorktreeRowsChanges((event) => this.emitClientEvent(event))

  protected onTitleAgentStatusChanged(): void {
    this.worktreeRowsChanges?.changed()
  }

  /** The connector seam; null (no store) refuses every connector call. */
  getExternalConversationSeam(): ExternalConversationSeam | null {
    return this.externalConversations.current()
  }

  /** A bot thread in this chat is no longer new: the owner opened the chat, or a run owns it. */
  markBotThreadSeen(sessionId: string): void {
    this.externalConversations.threadSeen(sessionId)
  }

  /** The bot whose home a worktree is, or whose home it sits under (its agents work for that bot). */
  private botOfWorkspace(worktreeId: string): string | null {
    const homes = new Map<string, string>(
      this.bots.list().map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot.id])
    )
    if (homes.has(worktreeId)) {
      return homes.get(worktreeId) ?? null
    }
    const lineage = this.store?.getAllWorkspaceLineage?.() ?? {}
    const owner = [...worktreesUnderHomes(lineage, [...homes.keys()])].find(([, ids]) =>
      ids.has(worktreeId)
    )
    return owner ? (homes.get(owner[0]) ?? null) : null
  }

  onChatMessageAdmitted(message: AdmittedMessage): void {
    this.externalConversations.current()?.messageAdmitted(message)
    this.externalConversations.slackMirror()?.admitted(message)
  }

  /** Posts the owner's Orca-typed messages to their bot chats' Slack threads; null without a store. */
  getSlackMirror(): SlackMirror | null {
    return this.externalConversations.slackMirror()
  }

  /** A bot's new thread shows in its Activity without waiting for an agent to start. */
  onConversationLinked(): void {
    this.botChangeNotices.changed({ kinds: ['threads'] })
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
    const takes = (feature: ConnectorCloudFeature) => cloud?.cloudFeatures()?.has(feature) ?? false
    this.automation.takesThreadReplies = () => cloud?.takesThreadReplies() ?? false
    this.automation.placeRefs = () => cloud?.refResolver() ?? null
    this.automation.triggerPeople = (bot) =>
      cloud && takes('triggers.people')
        ? cloudTriggerPeopleSearch(botsCloudClient(cloud), bot)
        : null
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
    this.agentTransitions.subscribe((change) => this.terminalAgentPhonePush.observe(change))
    followAgentPhasesForBots(this.agentTransitions, this.botChangeNotices, {
      hasBots: () => this.bots.list().length > 0,
      botOfWorkspace: (worktreeId) => this.botOfWorkspace(worktreeId),
      botOfPane: (paneKey) => {
        const index = this.botChatTreeIndex
        const id = this.getAgentStatusOrchestrationContextForPaneKey(paneKey)?.dispatchId
        return index?.botOfPane(paneKey) ?? (id ? (index?.botOfDispatch(id) ?? null) : null)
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
        if (!find() && index && !index.readEveryBot()) {
          return { kinds: ['workers'] }
        }
        const botId = find()
        return botId ? { botIds: [botId], kinds: ['workers'] } : null
      }
    )
    this.agentTransitions.subscribe((change) => {
      this.terminalWorkerApprovals.observePaneChange(change)
      this.terminalWorkerTurnStops.observe(change)
      this.workerAutoReleaseActivity.observePane(change)
      if (change.kind === 'moved') {
        this.claudeSessionNames.observeTurnChange(change.paneKey)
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
  isWorkerAgentInTurn(row: Pick<WorkerTerminalResourceRow, 'pane_key' | 'terminal_handle'>) {
    const chat = resolveStructuredWorkerIdentity(row.terminal_handle, this._orchestrationDb)
    return chat
      ? chatStatusInTurn(getStructuredAgentSessionHost()?.readStatusSummary(chat.sessionId)?.status)
      : row.pane_key !== null && terminalPhaseInTurn(this.agentTransitions.phaseOf(row.pane_key))
  }

  /** Attach after higher layers subscribe; also drive generated tab titles. */
  attachAgentStatusStore(store: AgentStatusStoreView): () => void {
    this.externalConversations.current()
    const detachTransitions = this.agentTransitions.attach(store)
    const detachCrew = watchHookRowsForCrews(store, this.crewChanges, this.crewStatusFreshness)
    this.crewChanges.notify(new Set(['status', 'names']))
    const detachRows = store.subscribeStatusRowMutations(({ before, after }) => {
      this.worktreeRowsChanges?.changed()
      if (before && !after) {
        this.claudeSessionNames.resetPane(before.paneKey)
      }
    })
    const sub = store.subscribeEnrichedStatus?.bind(store)
    const detachTitles = sub
      ? subscribeHookStatusTitles({ subscribeEnrichedStatus: sub }, this)
      : null
    return () => {
      detachCrew()
      detachRows()
      this.crewChanges.notify(new Set(['status', 'names']))
      detachTitles?.()
      detachTransitions()
    }
  }

  private readTerminalAgentWorkspaceLabels(id: string, pane: string): TerminalAgentWorkspaceLabels {
    const store = this.store
    const tabId = parsePaneKey(pane)?.tabId
    const fallback =
      (tabId ? this.tabs.get(tabId)?.title?.trim() : undefined) ||
      this.agentTransitions.latestRow(pane)?.agentType ||
      'workspace'
    const scope = parseWorkspaceKey(id)
    if (scope?.type === 'folder') {
      const folder = store?.getFolderWorkspaces?.().find((f) => f.id === scope.folderWorkspaceId)
      const group = store?.getProjectGroups?.().find((g) => g.id === folder?.projectGroupId)
      return { repoLabel: group?.name, worktreeLabel: folder?.name || fallback }
    }
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : id
    const listed = this.resolvedWorktrees.peek()?.worktrees.find((item) => item.id === worktreeId)
    const meta = listed ? undefined : store?.getWorktreeMeta(worktreeId)
    const repoId = listed?.repoId ?? (meta ? getRepoIdFromWorktreeId(worktreeId) : undefined)
    const worktreeLabel = listed?.displayName || listed?.branch || meta?.displayName || fallback
    return { repoLabel: repoId ? store?.getRepo(repoId)?.displayName : undefined, worktreeLabel }
  }
}
