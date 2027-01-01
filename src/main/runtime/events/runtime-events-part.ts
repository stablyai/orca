import type { ActivityMarks } from '#shared/agent-status/activity-marks/activity-mark-patch'
import type { AutomationsChangedPayload } from '#shared/remote-runtime/session-graph/runtime-client-events'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '#shared/sidebar-list/feed/sidebar-inputs-switch'
import type { WorkspaceCleanupRunFinishedEvent } from '#shared/workspace-cleanup/workspace-cleanup-run'
import type { WorkspaceMetadataSet } from '#shared/worktree/metadata/workspace-metadata-set'
import { ownsHostReadMarks } from '../../bots/team-share/teammate-rules'
import type { PullRequestChange } from '../../github/pull-requests/refresh/pull-request-changed-events'
import { noteMcpHostListChanged } from '../../mcp-servers/mcp-host-list-changes'
import { activityMarkRegistryForStore } from '../client/activity-marks/activity-mark-registry'
import { publishEveryonesActivityMarkChanges } from '../client/activity-marks/teammate-activity-marks'
import { AgentListVerdictMirror } from '../client/agent-list-verdict-mirror'
import { RuntimeClientEventBus } from '../client/events/runtime-client-event-bus'
import { WorktreeRowsChanges } from '../client/events/worktree-rows-change-events'
import { RuntimeSubscriptionRegistry } from '../client/runtime-subscription-registry'
import { RuntimeMobileNotificationController } from '../push/notifications/runtime-mobile-notification-controller'
import { WorkspaceChangeNotices } from '../workspaces/catalog/workspace-change-notices'
import { RuntimeWorktreeLifecycleEvents } from '../workspaces/lifecycle/runtime-worktree-lifecycle-events'
import type { RuntimeWorktreeLifecycleEvent } from '../workspaces/lifecycle/worktree-lifecycle-event'
import { RuntimeWorkspaceNavigation } from '../workspaces/startup/runtime-workspace-navigation'
import { onHostShutdown } from '../../host/host-shutdown-state'
import type { RuntimeEvents, RuntimeEventsDeps } from './runtime-events-contract'
import { StructuredPromptSettlements } from './structured-prompt-settlements'
import { AgentLifecyclePublisher } from './outbound-webhooks/agent-lifecycle-publisher'
import { OutboundWebhookService } from './outbound-webhooks/outbound-webhook-service'

export class RuntimeEventsPart implements RuntimeEvents {
  /** First, because the fields below send on it. */
  readonly clientEvents = new RuntimeClientEventBus({
    makeTitleGateKey: (rawTitle, normalizedTitle) =>
      this.deps.output().makeDecorativeTitleGateKey(rawTitle, normalizedTitle),
    onConsumerAvailabilityChanged: () =>
      this.deps.output().terminalSideEffects.refreshConsumerAvailability()
  })
  readonly emitClientEvent = this.clientEvents.emit.bind(this.clientEvents)
  /** Whether a client taking these tab lists hears an event. */
  readonly clientEventHeard = this.clientEvents.hears.bind(this.clientEvents)

  readonly worktreeLifecycleEvents =
    new RuntimeWorktreeLifecycleEvents<RuntimeWorktreeLifecycleEvent>()
  readonly subscriptions = new RuntimeSubscriptionRegistry()
  readonly mobileNotifications = new RuntimeMobileNotificationController()
  readonly promptSettlements = new StructuredPromptSettlements(
    this.mobileNotifications.reconcileStructuredPromptAttention.bind(this.mobileNotifications)
  )
  readonly agentLifecycle = new AgentLifecyclePublisher()
  readonly outboundWebhooks: OutboundWebhookService
  readonly agentList = new AgentListVerdictMirror((paneKeys) => this.emitAgentListChanged(paneKeys))
  readonly workspaceNavigation = new RuntimeWorkspaceNavigation({
    getNotifier: () => this.deps.window.notifier,
    emitClientEvent: (event) => this.emitClientEvent(event)
  })
  readonly workspaceChanges: WorkspaceChangeNotices
  // The sidebar feed's activity facts already announce row changes when it is on.
  readonly worktreeRowsChanges = ORCA_SIDEBAR_INPUTS_IS_MAIN
    ? null
    : new WorktreeRowsChanges((event) => this.emitClientEvent(event))

  constructor(private readonly deps: RuntimeEventsDeps) {
    const profileDirectory = deps.host.store?.getProfileStorageDirectory?.() ?? ''
    this.outboundWebhooks = new OutboundWebhookService({
      profileDirectory,
      hostId: () => deps.host.runtimeId
    })
    this.agentLifecycle.subscribe((event) => this.outboundWebhooks.dispatchEvent(event))
    onHostShutdown(() => this.outboundWebhooks.dispose())
    this.workspaceChanges = new WorkspaceChangeNotices({
      getNotifier: () => deps.window.notifier,
      emitClientEvent: (event) => this.emitClientEvent(event),
      getRepos: () => deps.host.store?.getRepos() ?? [],
      repoScans: deps.catalog.repoScans,
      invalidateWorktreeListing: () => deps.catalog.invalidateResolvedWorktreeCache(),
      automationsChanged: () => deps.bots().botChangeNotices.changed({ kinds: ['automations'] }),
      projectsChanged: () => deps.bots().notifyProjectBoundBotMcpScopesChanged()
    })
  }

  countTerminalSideEffectConsumingClientEventListeners(): number {
    return this.clientEvents.countTerminalSideEffectConsumers()
  }

  wireActivityMarkChanges(): void {
    publishEveryonesActivityMarkChanges(this.deps.host.store, (event, paneKeys) => {
      this.emitClientEvent(event)
      if (!event.accountId) {
        this.agentList.noteMarksChanged(paneKeys ?? null)
      }
    })
  }

  readWindowlessMarks(): ActivityMarks | null {
    if (this.agentList.hasPublication()) {
      return null
    }
    return activityMarkRegistryForStore(this.deps.host.store)?.marks() ?? null
  }

  onWorktreeLifecycle(listener: (event: RuntimeWorktreeLifecycleEvent) => void): () => void {
    return this.worktreeLifecycleEvents.on(listener)
  }

  /** Unlike coarse repoId-only changes, lifecycle events name the workspace; removals resolve only id/path before teardown. */
  emitWorktreeLifecycle(event: RuntimeWorktreeLifecycleEvent): void {
    this.worktreeLifecycleEvents.emit(event)
  }

  notifyWorktreesChanged(
    ...args: Parameters<WorkspaceChangeNotices['notifyWorktreesChanged']>
  ): void {
    this.workspaceChanges.notifyWorktreesChanged(...args)
  }

  publishWorkspaceMetadataSet(set: WorkspaceMetadataSet): void {
    this.workspaceChanges.publishWorkspaceMetadataSet(set)
  }

  notifyReposChanged(): void {
    this.workspaceChanges.notifyReposChanged()
  }

  notifyAutomationsChanged(payload?: AutomationsChangedPayload): void {
    this.workspaceChanges.notifyAutomationsChanged(payload)
  }

  /** The cleanup runner finished a run on this host; clients may toast. */
  notifyWorkspaceCleanupRunFinished(run: WorkspaceCleanupRunFinishedEvent['run']): void {
    this.workspaceChanges.notifyWorkspaceCleanupRunFinished(run)
  }

  notifyBranchRenamed(repoId: string): void {
    this.workspaceChanges.notifyBranchRenamed(repoId)
  }

  notifyFolderWorkspaceChanged(): void {
    this.workspaceChanges.notifyFolderWorkspaceChanged()
  }

  notifyWorktreesChangedForRemoteClients(repoId: string): void {
    this.workspaceChanges.notifyWorktreesChangedForRemoteClients(repoId)
  }

  // Host repo IPC bypasses runtime methods; invalidate paired clients without duplicating local repos:changed (#11994).
  notifyReposChangedForRemoteClients(): void {
    this.emitClientEvent({ type: 'reposChanged' })
  }

  // The PR coordinator is fed by desktop IPC, so its refreshes reach paired clients only through here.
  notifyPullRequestChangedForRemoteClients(change: PullRequestChange): void {
    this.emitClientEvent({ type: 'pullRequestChanged', ...change })
  }

  acknowledgeOwnerAttention(
    ...[acknowledgement, reader]: Parameters<RuntimeEvents['acknowledgeOwnerAttention']>
  ): void {
    if (!ownsHostReadMarks(reader)) {
      return
    }
    this.mobileNotifications.acknowledgeAttention(acknowledgement)
    this.emitClientEvent({ type: 'notificationAttentionAcknowledged', acknowledgement })
  }

  notifyMcpServersChanged(meta?: { displayOnly?: boolean }): void {
    if (!meta?.displayOnly) {
      noteMcpHostListChanged()
    }
    this.deps.window.notifier?.mcpServersChanged()
    this.emitClientEvent({ type: 'mcpServersChanged' })
  }

  /** What this host keeps of its threads changed. */
  notifyThreadsChanged(): void {
    this.deps.window.notifier?.threadsChanged()
    this.emitClientEvent({ type: 'threadsChanged' })
  }

  /** What mobileRelay.hosts.list answers changed. */
  notifyRelayHostsChanged(): void {
    this.emitClientEvent({ type: 'relayHostsChanged' })
  }

  /** A relayed server's agent rows changed. */
  notifyRelayHostRowsChanged(hostId: `runtime:${string}`): void {
    this.emitClientEvent({ type: 'relayHostRowsChanged', hostId })
  }

  private emitAgentListChanged(paneKeys: ReadonlySet<string> | null): void {
    const botIds = this.deps.bots().agentListChangedBotIds(paneKeys)
    this.emitClientEvent(
      botIds ? { type: 'agentListChanged', botIds } : { type: 'agentListChanged' }
    )
  }
}
