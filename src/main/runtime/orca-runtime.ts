import { registerTerminalInputScreenReader } from './terminal/output/terminal-input-screen-observation'
import { announceAgentCliUpdatesFinished } from '../agent-cli-update/agent-cli-update-events'
import { announceCodexHistorySizeChanges } from '../codex/history/disk-usage/codex-history-size-events'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { chatMailPlace } from '../external-conversations/external-conversation-links'
import { loadBotSubsystems } from './construction/bot-subsystems-slot'
import * as BotHosts from './construction/lazy-bot-runtime-hosts'
import { chatReplyFollowUp } from './rpc/methods/orchestration/messaging/reply-follow-up'
import type { SessionOptionValue } from '../../shared/native-chat/input/native-chat-session-options'
import type { RuntimeLinearCommandSurface } from './integrations/linear/runtime-linear-command-surface'
import { installRuntimeLinearCommandSurface } from './integrations/linear/runtime-linear-command-surface'
import { publishNativeChatPreferenceChanges } from './agent-session/launch/runtime-native-chat-preference-events'
import { watchManualAccountSwitches } from './agent-session/installation/manual-switch-limited-agents'
import { publishSettingsChanges } from './client/settings/runtime-settings-change-events'
import { publishWorkspaceViewChanges } from './client/settings/runtime-workspace-view-change-events'
import { syncPRAutoRefreshCadence } from '../github/pull-requests/refresh/pr-auto-refresh-cadence-sync'
import { sidebarFactsRuntime } from './sidebar-inputs/orca-runtime-sidebar-temporal'
import { OrcaRuntimeWithWindowOwnership } from './window-ownership/orca-runtime-window-ownership'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type { RuntimeCommandSurfaceHost } from './construction/runtime-installed-command-surfaces'
import type {
  AgentLaunchTabPublished,
  AgentLaunchTabPublishRequest
} from '../../shared/agent-launch/contracts/agent-launch-tab-publication'
import type {
  AgentLaunchPaneAddress,
  AgentLaunchPaneVerdict
} from '../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import { registerWorktreeChangeInvalidator } from '../workspaces/catalog/worktree-change-invalidators'
import { onWorktreeCatalogHeadsPatched } from '../workspaces/catalog/repo-worktree-catalog-owner'
import { peekOpenedAgentSessionRecordStore } from './agent-session/records/agent-session-record-store-slot'
import { createAgentLaunchRecordWarmupGate } from './construction/agent-launch-record-warmup-gate'
import * as WorkspaceLayouts from './terminal/surface/workspace-layout-stream'
import type { RemoteLayoutSnapshot } from '../../shared/remote-runtime/session-graph/remote-layout-snapshot'
import { registerDetectedWorktreeScanInvalidation } from '../ipc/worktrees/listing/register-detected-worktree-scan-invalidation'
import { createLazyWorkspaceReferenceQueries } from './workspaces/references/lazy-workspace-reference-queries'
import { registerWorktreeCatalogRoutes } from './workspaces/catalog/worktree-catalog-live-route'
import type { RuntimeReferenceFindParams } from '../../shared/workspace-attachments/runtime-reference-contracts'
import type { LayoutApplyReply } from '../../shared/workspace-layout/workspace-layout-command-types'
import { rekeyMovedPaneOwners } from './terminal/identity/moved-pane-owner-rekey'
import * as Layout from './terminal/layout/runtime-layout-apply'
import type { TerminalCreateOptions } from './terminal/launch/terminal-create-options'
import type { StructuredAgentAvailabilityReader as AvailabilityReader } from './agent-session/launch/structured-agent-availability'
import { LazyStructuredAgentAvailability } from './agent-session/launch/lazy-structured-agent-availability'
import { PairedServerRowsProducer } from './sidebar-inputs/workspace-rows/paired-server-rows-producer'
import { RepoIconDataUrls } from './sidebar-inputs/repo-icons/repo-icon-data-urls'
import { getMainHttpClient } from '../network/http-client'
import { WorkspaceRowsProducer } from './sidebar-inputs/workspace-rows/workspace-rows-producer'
import { getRuntimeDesktopSurface } from './construction/runtime-desktop-surface'
import { CollapseWriteOrder } from './client/settings/workspace-view-collapse-writes'
import { SidebarInputsFeed } from './sidebar-inputs/feed/sidebar-inputs-feed'
import { sidebarInputsFeedDomains } from './sidebar-inputs/sidebar-inputs-feed-domains'
import { requireSwitchedOn } from './construction/require-sidebar-inputs-enabled'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getHostDisplayLabelOverrides } from '../../shared/execution-host/host-setting-overrides'
import type { OrchestrationDb } from './orchestration/db/orchestration-db'
import {
  notifyAgentQuestionLazy,
  startRestoredWorkerMailLazy
} from './orchestration/restored-worker-mail-startup'
import type { Bot, BotAgent } from '../../shared/bot-types'
import type { PeerServerAnswerStatus } from './orchestration/federation/peer-mail/peer-mail-relay'
import { LazyPeerMailRelay } from './orchestration/federation/peer-mail/lazy-peer-mail-relay'
import { watchPairedServerAskListening } from './orchestration/federation/paired-server-asks/paired-server-ask-listening'
import { createBotHomeTabGuard } from './window-ownership/window-bot-home-tab-lock'

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- SAFETY: The existing Linear installer supplies the canonical prototype surface.
class OrcaRuntimeService extends OrcaRuntimeWithWindowOwnership {
  protected override assertStructuredQueuedMessageAllowed(sessionId: string, messageId: string) {
    BotHosts.assertBotGroupQueuedMessage(this, sessionId, messageId)
  }

  // Bot rules only for bot sessions; lazy, as the base builds its mail delivery first.
  protected override structuredMailOwner() {
    return BotHosts.lazyBotMailOwner(this)
  }

  protected override structuredMailReplyFollowUp = chatReplyFollowUp(this)

  protected override chatConversationPlace(sessionId: string, from: AgentMessageSource) {
    return this.store ? chatMailPlace(this.store, sessionId, from) : null
  }

  protected override botGroupRoomMailArrived(groupId: string): void {
    BotHosts.takeBotGroupRoomMail(this, groupId, () => this._orchestrationDb)
  }

  protected override async leaveBotGroups(botId: string): Promise<void> {
    const { forgetPairedServerAsksOf } =
      await import('./orchestration/federation/paired-server-asks/paired-server-ask-removal')
    forgetPairedServerAsksOf(this, botId)
    return (await loadBotSubsystems()).runtimeBotGroups(this).removeBot(botId)
  }

  /** Moves a bot's saved tool values out of its folder and Claude's config before its CLI runs. */
  protected override async scrubBotToolSecrets(bot: Bot, agent?: BotAgent) {
    const { scrubBotToolSecrets: scrub } = await import('./rpc/methods/bots-tools')
    return scrub(this, bot, agent)
  }

  // Lazy: the database can open, and arm relays, while the runtime is still constructing.
  declare private peerMailRelay: LazyPeerMailRelay | undefined

  override ensureOrchestrationFederationRelay(runId?: string, opt?: { keepAwake?: boolean }): void {
    super.ensureOrchestrationFederationRelay(runId, opt)
    this.ensureOrchestrationPeerMailRelay()
  }

  /** `listen` looks at every paired server again, for asks an agent here can now take. */
  ensureOrchestrationPeerMailRelay(environmentId?: string, options?: { listen: true }): void {
    this.peerMailRelay ??= new LazyPeerMailRelay(this, () => this.orchestrationEnvironmentTransport)
    this.peerMailRelay.ensure(environmentId, options)
  }

  /** Whether the pairing store still holds this server; true when there is no store to ask. */
  async isOrchestrationEnvironmentPaired(environmentId: string): Promise<boolean> {
    return (await this.orchestrationEnvironmentTransport?.hasEnvironment?.(environmentId)) !== false
  }

  /** What the pull loop last heard from a paired server, without asking it. */
  getPeerServerAnswerStatus(environmentId: string): PeerServerAnswerStatus | undefined {
    return this.peerMailRelay?.answerStatus(environmentId)
  }

  override stopOrchestrationFederationRelay(): void {
    super.stopOrchestrationFederationRelay()
    this.peerMailRelay?.stop()
  }

  /** Sidebar facts are absent unless ORCA_SIDEBAR_INPUTS=main. */
  // prettier-ignore
  get sidebarFacts() { return sidebarFactsRuntime(this) }
  // Idle without relay hosts; refresh only while a window or phone consumes sidebar state.
  readonly pairedServerRows = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? new PairedServerRowsProducer({
        hasDemand: () =>
          this.sidebarInputsFeed?.subscribed === true ||
          (this.authoritativeWindowId !== null &&
            this.authoritativeWindowId !== HEADLESS_RUNTIME_WINDOW_ID &&
            this.store?.getUI?.().sidebarOpen !== false),
        hostLabelOverrides: () => getHostDisplayLabelOverrides(this.requireStore().getSettings())
      })
    : null
  // The phone's page shell loads no https image, so it draws repo icons from these.
  readonly repoIconDataUrls = new RepoIconDataUrls({
    repos: () => this.store?.getRepos() ?? [],
    fetch: (url, init) => getMainHttpClient().fetch(url, init),
    encoder: () => getRuntimeDesktopSurface().encodeRepoIconPng
  })
  readonly collapseWriteOrder = ORCA_SIDEBAR_INPUTS_IS_MAIN ? new CollapseWriteOrder() : null
  readonly workspaceRows = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? new WorkspaceRowsProducer({
        store: this.store,
        // Join metadata at read time so writes do not wait on Git scans.
        scan: () => this.scanResolvedWorktreeRepos(),
        join: (scans) => this.joinResolvedWorktreeScans(scans),
        visible: (snapshot) => this.visibleResolvedWorktreeSnapshot(snapshot),
        lifecycle: this.workspaceLifecycle,
        onClientEvent: (listener, options) => this.onClientEvent(listener, options)
      })
    : null
  readonly sidebarInputsFeed = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? new SidebarInputsFeed(
        () =>
          sidebarInputsFeedDomains({
            facts: requireSwitchedOn(this.sidebarFacts),
            pairedServerRows: requireSwitchedOn(this.pairedServerRows),
            workspaceLifecycle: requireSwitchedOn(this.workspaceLifecycle),
            workspaceRows: requireSwitchedOn(this.workspaceRows),
            repoIcons: this.repoIconDataUrls,
            store: () => this.store,
            onClientEvent: (listener, options) => this.onClientEvent(listener, options),
            onInstallationIdLoaded: (id) => this.setOwnStoreInstallationId(id)
          }),
        (event) => this.emitClientEvent(event)
      )
    : null

  private readonly references = createLazyWorkspaceReferenceQueries({
    runtime: this,
    store: () => this.requireStore(),
    cachedWorktrees: () => this.resolvedWorktrees.peek()?.worktrees,
    scanWorktrees: () => this.listResolvedWorktrees(),
    resolveRepo: (selector) => this.resolveRepoSelector(selector),
    getOrchestrationDbIfAvailable: () => this.getOrchestrationDbIfAvailable(),
    openAgentSessionRecordStore: () => this.openAgentSessionRecordStore(),
    listRepos: () => this.listRepos()
  })

  listWorkspaceReferences(selector: string, cwd?: string) {
    return this.references.list(selector, cwd)
  }

  findWorkspaceReferences(params: RuntimeReferenceFindParams) {
    return this.references.find(params)
  }

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithWindowOwnership>) {
    super(...args)
    registerTerminalInputScreenReader(this.terminalRunFacts, this.headlessTerminals)
    // Bot hosts install with the bot subsystems: at once for a profile that loaded them.
    const withBotHosts = BotHosts.botHostInstaller(this)
    // Headless hosts must register both invalidators themselves; they never load desktop IPC.
    registerDetectedWorktreeScanInvalidation()
    registerWorktreeChangeInvalidator((repoId) => this.invalidateWorktreeCatalog(repoId))
    onWorktreeCatalogHeadsPatched(() => this.invalidateResolvedWorktreeCache())
    registerWorktreeCatalogRoutes(this.store, (repoId) => this.notifyPublishedCatalog(repoId))
    publishWorkspaceViewChanges(this.store, (event) => this.emitClientEvent(event))
    withBotHosts((bots) => bots.publishBotViewChanges(this.store, this))
    publishNativeChatPreferenceChanges(this.store, (event) => this.emitClientEvent(event))
    publishSettingsChanges(this.store, (event) => this.emitClientEvent(event))
    watchManualAccountSwitches(this, this.store)
    this.wireActivityMarkChanges()
    announceAgentCliUpdatesFinished((event) => this.emitClientEvent(event))
    announceCodexHistorySizeChanges(() => this.notifyCodexHistorySizeChanged())
    this.automation.promptsWithdrawn = BotHosts.settlesWithdrawnGroupTurns(this)
    withBotHosts((bots) => {
      this.botSessions = bots.botSessionHooks(this)
      this.botChatTreeIndex = bots.runtimeBotChatTreeIndex(this)
      this.automation.botChat = bots.withGroupRoomChats(this, this.automation.botChat)
      bots.followBotPermissionDefault(this, this.store?.onSettingsChanged?.bind(this.store))
    })
    watchPairedServerAskListening(this, this.store?.onSettingsChanged?.bind(this.store))
    syncPRAutoRefreshCadence(this.store)
    this.wireWindowOwnership(() => BotHosts.localBotGroupsForOwnership(this))
    this.windowOwnership.setBotHomeTabGuard(createBotHomeTabGuard(() => this.bots))

    this.terminalIdentity.handleTouches.listenPty((ptyId) =>
      this.workspaceLayoutStream.markRemoteHandlesDirty(ptyId ?? undefined)
    )
  }

  protected override getOwnershipLayoutStream = () => this.workspaceLayoutStream
  protected override getOwnershipWorkspaceRows = () => this.workspaceRows
  protected override getOwnershipPairedServerRows = () => this.pairedServerRows

  readonly openedOrchestrationDb = () => this._orchestrationDb
  readonly watchPtyChanges = this.terminalIdentity.watchPtyChanges
  private readonly chatAvailability = new LazyStructuredAgentAvailability(() => this.store, this)

  /** Subscribe from first use; returns the release function. */
  subscribeStructuredAgentAvailability = (read: AvailabilityReader): (() => void) =>
    this.chatAvailability.subscribe(read)

  /** Whether a layout-owning window can show a tab before process creation. */
  canPublishAgentLaunchTab = (): boolean =>
    Boolean(this.notifier?.publishAgentLaunchTab && this.hasAuthoritativeWindow())

  /** Publish before spawn when a window owns the layout; otherwise return null. */
  publishAgentLaunchTab = (
    request: Omit<AgentLaunchTabPublishRequest, 'requestId'>
  ): Promise<AgentLaunchTabPublished> | null =>
    this.hasAuthoritativeWindow()
      ? (this.windowNotifierFor(request.worktreeId)?.publishAgentLaunchTab?.(request) ?? null)
      : null

  /** Retain final verdicts, clear settled ones, and remove withdrawn panes without removing split siblings. */
  reportAgentLaunchPaneVerdict(
    pane: AgentLaunchPaneAddress,
    verdict: AgentLaunchPaneVerdict
  ): void {
    this.notifier?.agentLaunchPaneVerdict?.({ ...pane, verdict })
  }

  private readonly agentLaunchRecordWarmup = createAgentLaunchRecordWarmupGate({
    isOpen: () => peekOpenedAgentSessionRecordStore() !== null,
    open: () => this.openAgentSessionRecordStore()
  })

  /** Startup settled; opening still waits for a launch-capable client. */
  noteAgentLaunchStartupSettled(): void {
    this.agentLaunchRecordWarmup.startupSettled()
    // Retry only: watches are admitted by the host's serving milestone, which this timer can precede.
    this.startPullRequestWatches()
  }

  /** Warm up before the first client launch so that launch does not open the record. */
  noteAgentLaunchClientReady(): void {
    this.agentLaunchRecordWarmup.launchClientReady()
  }

  /** Plan a pane spawn through the host launch planner, including runtime attribution. */
  async planAgentPaneLaunch(
    worktreeId: string,
    opts: TerminalCreateOptions,
    sessionOptions?: Readonly<Record<string, SessionOptionValue>>
  ): Promise<TerminalCreateOptions> {
    const workspace = await this.resolveTerminalWorkspaceLaunchScope(`id:${worktreeId}`)
    return this.resolveAgentTerminalCreateOptions(workspace, opts, sessionOptions)
  }

  private readonly workspaceLayoutStream = new WorkspaceLayouts.WorkspaceLayoutStream({
    store: () => this.store,
    homeHostId: (key) => this.tryGetWorkspaceSessionHostIdForWorktree(key),
    liveTitle: (ptyId) => this.getTrackedDisplayTitleForPty(ptyId) || null,
    routeListingToken: () => this.getTwinRepoRouteListingToken(),
    isExcludedPartition: (hostId) => this.isLayoutPartitionExcluded(hostId),
    refreshRetainedSourceExclusions: (inv) => this.refreshRetainedSourcePartitionExclusions(inv),
    remoteTerminalHandle: (ptyId) => this.resolveRemotePaneTerminalHandle(ptyId),
    isQuitting: () => this.isFrozenForQuit(),
    ...this.paneFactSources()
  })

  protected markPaneLiveTitlesDirty(ref: string): void {
    this.terminalIdentity.handleTouches.touchInstallPty(ref)
    this.workspaceLayoutStream.markLiveTitlesDirty(ref)
  }

  protected continueRestoredWorkerMail(db: OrchestrationDb): void {
    const isCurrent = () => this._orchestrationDb === db
    startRestoredWorkerMailLazy(this, db, isCurrent)
    BotHosts.restoreBotGroups(this, () => isCurrent() && !db.isClosed)
    this.startQuestionReconciler(db, (taker, ids, chat) =>
      notifyAgentQuestionLazy(this, taker, ids, chat)
    )
  }

  /** Apply a window command to the partitions that hold its tab. */
  protected async applyRoutedLayoutCommand(
    command: Layout.WindowLayoutCommand,
    run?: Layout.RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply> {
    // Wait for live terminal placement before creating the first workspace surface.
    const placing = this.restoredTerminals.settledFor(command)
    const apply = (): Promise<LayoutApplyReply> =>
      Layout.applyWindowLayoutCommand(
        this.requireStore(),
        (worktreeId, tabId) =>
          tabId !== null
            ? this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId)
            : [this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId) ?? []].flat(),
        command,
        { ...this.layoutFollowUps, onPaneMoved: (move) => rekeyMovedPaneOwners(this, move) },
        { ...this.layoutCommandRun(command), ...run }
      )
    // Order sleep/wake/restartPane after previously accepted hook statuses.
    return this.answerLayoutWrite(
      () =>
        ['sleep', 'wake', 'restartPane'].includes(command.type)
          ? this.inResumeRecordOrder(apply)
          : this.recordingLayoutClose(command, () => placing?.then(apply) ?? apply()),
      'workspace' in command ? this.ownerWindowKeyForWorkspaceKey(command.workspace) : undefined
    )
  }

  /** Display-only copies of paired-server layouts. */
  getRemoteLayoutSnapshots = (
    environmentIds?: ReadonlySet<string>
  ): Record<string, RemoteLayoutSnapshot> =>
    this.store?.getRemoteLayoutSnapshots?.(environmentIds) ?? {}

  /** Return the already-open record store without waiting. */
  openedAgentSessionRecordStore = peekOpenedAgentSessionRecordStore
}
// Linear installs these methods on the final runtime prototype below.
// oxlint-disable-next-line typescript/consistent-type-definitions, typescript/no-unsafe-declaration-merging -- SAFETY: This merge models the installed Linear API.
interface OrcaRuntimeService extends RuntimeLinearCommandSurface {}

type OrcaRuntimeServiceExport = RuntimeCommandSurfaceHost<OrcaRuntimeService>
const OrcaRuntimeServiceExport: {
  new (...args: ConstructorParameters<typeof OrcaRuntimeService>): OrcaRuntimeServiceExport
  readonly prototype: OrcaRuntimeServiceExport
} = OrcaRuntimeService
export { OrcaRuntimeServiceExport as OrcaRuntimeService }
installRuntimeLinearCommandSurface(OrcaRuntimeServiceExport.prototype)
