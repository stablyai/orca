import {
  AdvertisedRuntimeCapabilities,
  hostBrowserUnavailableCause,
  windowsProcessStartTimeStatus
} from '../hosts/advertised-runtime-capabilities'
import { agentCliConsentOwner } from '../host-runtime-capabilities'
import { buildRuntimeStatusDegradations } from '../hosts/runtime-status-degradations'
import { WORKTREE_CREATE_MIN_RETENTION_MS } from '../workspaces/creation/worktree-create-idempotency'
import { MACHINE_NAME_PUBLISH_WAIT_MS } from '../hosts/platform-probe/runtime-machine-name'
import { resolveAvailableWindowsTerminalShell } from '#shared/shell/launch/windows-terminal-shell'
import { readCachedGitBashAvailability } from '../../pty/shell-startup/git-bash'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { WorktreeRemovalPtyStop } from '../workspaces/removal/worktree-removal-pty-stop'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { RuntimeNotifier } from './events/runtime-notifier-contract'
import { NativeChatLaunchDraftOwner } from '../agent-session/launch/native-chat-launch-draft-owner'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithPtyController } from '../terminal/lifecycle/orca-runtime-pty-controller'
import {
  guardDesktopSurface,
  guardWindowRelays,
  setWindowPtyRelayLists,
  type WindowRelayLists
} from './events/window-relay-guard'
import { setRuntimeDesktopSurfaceGate } from '../construction/runtime-desktop-surface'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { getRuntimeBrowserPageRegistry } from '../browser/client-pages/runtime-browser-page-registry'
import { windowOwns } from '../session-tabs/person/person-workspace-target'

import { activityMarkRegistryForStore } from './activity-marks/activity-mark-registry'
import { publishEveryonesActivityMarkChanges } from './activity-marks/teammate-activity-marks'
import { ClientHostedBrowserPageSaves } from '../browser/client-pages/client-hosted-browser-page-saves'
import { RuntimeClientUi } from './runtime-client-ui'
import type { ActivityMarks } from '../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { PersistedTrustedOrcaHooks } from '../../../shared/workspace-setup/orca-yaml-hook-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

import {
  type ExecutionHostId,
  getSettingsFocusedExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import type { MemorySnapshot, StatsSummary } from '../../../shared/diagnostics/process-stats-types'
import { collectMemorySnapshot } from '../../memory/collector'
import type { PersistedUIState } from '../../../shared/orca-profiles/persisted-ui-state-types'
import type { AgentPaneActivityChange } from '../../../shared/agent-status/presentation/agent-list-status'
import { AgentListVerdictMirror } from './agent-list-verdict-mirror'
import type { FeatureInteractionId } from '../../../shared/feature-education/interactions/feature-interaction-catalog'
import type { WorktreeTerminalStopOptions } from '../terminal/stop/worktree-terminal-stop-options'
import type { TerminalAgent } from '../../../shared/agent-status/identity/terminal-agent'
import { GENERIC_PROCESS_NAME_AGENTS } from '../../../shared/agent-status/process/agent-process-recognition'

/** A workspace, or a terminal whose tabs' workspace is its holder's list. */
export type WindowTarget = string | Pick<RuntimePtyWorktreeRecord, 'worktreeId'>

/** What this host answers its windows and paired clients about itself, and its line to the desktop window. */
export abstract class RuntimeClientState extends OrcaRuntimeWithPtyController {
  protected readonly nativeChatLaunchDraftOwner = new NativeChatLaunchDraftOwner({
    getHandle: (handle) => this.handles.get(handle),
    getPty: (ptyId) => this.ptysById.get(ptyId),
    tabWorkspaceOf: (pty) => this.tabWorkspaceOf(pty),
    paneOf: (pty) => this.paneOfPty(pty)
  })

  setNotifier(notifier: RuntimeNotifier | null): void {
    const lists = this.windowRelayLists()
    this.notifier = notifier ? guardWindowRelays(notifier, lists) : null
    setRuntimeDesktopSurfaceGate(notifier ? (surface) => guardDesktopSurface(surface, lists) : null)
    setWindowPtyRelayLists(notifier ? lists : null)
    if (notifier) {
      this.repositories.forkBackfill.start()
      queueMicrotask(() => this.retrySleptMailboxWakes())
    }
  }

  /** The CLI hooks notice, for the window showing this terminal. */
  sendAgentHookNotice = (ptyId: string, notice: AgentHookNotice): void => {
    this.notifier?.agentHookNotice?.(ptyId, notice)
  }

  /** The window's notifier for a workspace's tabs, or a terminal's; none for a teammate's own
   *  workspace, which no window shows. */
  protected windowNotifierFor(of: WindowTarget): RuntimeNotifier | null {
    return windowOwns(this.tabWorkspaceOf(of)) ? this.notifier : null
  }

  /** The workspace whose tabs a target is: itself, or the one a terminal is filed under. */
  protected tabWorkspaceOf(of: WindowTarget): string {
    return typeof of === 'string' ? of : of.worktreeId
  }

  /** A live terminal's record, for where its facts go (`isOwnerPty`). */
  ptyRecordOf(
    ptyId: string
  ): Pick<RuntimePtyWorktreeRecord, 'worktreeId' | 'title' | 'manualTitle'> | undefined {
    return this.ptysById.get(ptyId)
  }

  protected abstract getPtyRecordForPaneKey(paneKey: string): RuntimePtyWorktreeRecord | null

  /** The terminal a pane's status is about, live or kept after it ended, for where it goes. */
  ptyOfStatusPane(paneKey: string): Pick<RuntimePtyWorktreeRecord, 'ptyId' | 'worktreeId'> | null {
    const bound = this.getPtyRecordForPaneKey(paneKey)
    if (bound) {
      return bound
    }
    // Retired/re-filed PTYs leave live layout bindings while their records remain in ptysById.
    const parsed = parsePaneKey(paneKey)
    let fallback: RuntimePtyWorktreeRecord | null = null
    for (const pty of this.ptysById.values()) {
      if (
        pty.paneKey === paneKey ||
        (parsed && parsePaneKey(pty.paneKey ?? '')?.leafId === parsed.leafId)
      ) {
        if (pty.connected) {
          return pty
        }
        fallback = pty
      }
    }
    return fallback
  }

  protected countTerminalSideEffectConsumingClientEventListeners(): number {
    return this.clientEvents.countTerminalSideEffectConsumers()
  }

  /** What the window guard reads to tell a teammate's own workspace's PTYs, pages and tabs. */
  protected windowRelayLists(): WindowRelayLists {
    return {
      heldPty: (ptyId) => this.isTeammatePtyId(ptyId),
      heldPage: (browserPageId) => {
        const registry = getRuntimeBrowserPageRegistry(this)
        const page = registry.getPage(browserPageId)
        // Filed under a teammate's own workspace, or theirs while it starts.
        return page ? !windowOwns(page.workspaceId) : registry.heldBy(browserPageId) !== null
      }
    }
  }

  private readonly advertisedCapabilities = new AdvertisedRuntimeCapabilities()
  private headlessServer = false

  /** Set once at startup by a host with no desktop app. */
  markHeadlessServer(): void {
    this.headlessServer = true
  }

  /** Sharing refusals name a headless server; null keeps a desktop's device wording. */
  publishingServerName(): string | null {
    return this.headlessServer ? this.readMachineName() : null
  }

  /** Graph readiness alone, for the small liveness probe a restarting CLI polls. */
  getGraphStatus(): RuntimeStatus['graphStatus'] {
    return this.graphStatus
  }

  protected supportsProviderWorkspaceCreate(): boolean {
    return false
  }

  getStatus(): RuntimeStatus {
    // Advertise screencast for renderer/offscreen backends; headless ownership prevents client-local fallback.
    const hasRenderer = Boolean(this.hasAuthoritativeWindow())
    const hasOffscreen = !hasRenderer && Boolean(this.browserHostBindings.offscreenBackend)
    const settings = this.store?.getSettings?.()
    const floatingWorkspaceEnabled = settings?.floatingTerminalEnabled === true
    const capabilities = this.advertisedCapabilities.read({
      hasRenderer,
      hasOffscreen,
      hasUsageRateLimits: this.getUsageRateLimits() !== null,
      floatingWorkspaceEnabled,
      consent: agentCliConsentOwner(this) !== undefined
    })
    const cause = hostBrowserUnavailableCause(this, hasRenderer || hasOffscreen)
    const degradations = buildRuntimeStatusDegradations(
      this,
      cause,
      this.canRecoverPersistentLocalPtysFn
    )
    const gitBashAvailable =
      process.platform === 'win32' ? readCachedGitBashAvailability() : undefined
    const configuredShell = settings?.terminalWindowsShell ?? null
    const terminalWindowsShell =
      resolveAvailableWindowsTerminalShell(configuredShell, gitBashAvailable) ?? null
    const peerFingerprint = this.agentProjections.readPeerFingerprint()
    return {
      runtimeId: this.runtimeId,
      rendererGraphEpoch: this.rendererGraphEpoch,
      graphStatus: this.graphStatus,
      authoritativeWindowId: this.authoritativeWindowId,
      desktopWindowStatus: hasRenderer ? 'available' : this.getDesktopWindowStatusFn(),
      liveTabCount: this.tabs.size,
      liveLeafCount: this.leaves.size,
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
      capabilities: this.supportsProviderWorkspaceCreate()
        ? [...capabilities, WORKSPACE_PROVIDER_CREATE_CAPABILITY]
        : capabilities,
      ...(degradations ? { degradations } : {}),
      worktreeCreateIdempotency: { dedupeTtlMs: WORKTREE_CREATE_MIN_RETENTION_MS },
      ...windowsProcessStartTimeStatus(),
      hostPlatform: process.platform,
      machineName: this.readMachineName(),
      ...(this.headlessServer ? { headlessServer: true as const } : {}),
      ...(peerFingerprint ? { peerFingerprint } : {}),
      terminalWindowsShell,
      ...(gitBashAvailable !== undefined ? { gitBashAvailable } : {}),
      floatingWorkspaceEnabled,
      protocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
    }
  }

  readMachineName(): string {
    return this.machineName.read()
  }

  readPairedDeviceName(deviceId: string): string | null {
    return this.getPairedDeviceNameFn(deviceId)
  }

  /** Bound machine-name lookup; slow lookups temporarily publish hostname, then their result on the next read. */
  machineNameReady(): Promise<void> {
    return this.machineName.readyWithin(MACHINE_NAME_PUBLISH_WAIT_MS)
  }

  abstract retireStructuredAgentSessionTabFromSnapshot(sessionId: string): boolean

  abstract forgetStructuredSessionMail(sessionId: string): void

  abstract stopTerminalsForWorktree(
    worktreeSelector: string,
    options: WorktreeTerminalStopOptions
  ): Promise<{ stopped: number }>

  refreshPtyForegroundAgentFromController(
    ptyId: string,
    options: { afterTitleObservation?: number } = {}
  ): Promise<boolean> {
    return this.ptyForegroundAgent.refresh(ptyId, options.afterTitleObservation ?? 0)
  }

  /** Live unambiguous foreground agent for `handle` right now; null when unavailable or a shared basename. */
  async identifyLiveTerminalAgent(handle: string): Promise<TerminalAgent | null> {
    let ptyId: string | null = null
    try {
      ptyId = this.getTerminalPtyIdForHandle(handle)
    } catch {
      return null
    }
    if (!ptyId) {
      return null
    }
    const agent = await this.ptyForegroundAgent.identifyForeground(ptyId)
    return agent && !GENERIC_PROCESS_NAME_AGENTS.has(agent) ? agent : null
  }

  protected readonly clientBrowserPageSaves = new ClientHostedBrowserPageSaves({
    getStore: () => this.store,
    getRegistry: () => getRuntimeBrowserPageRegistry(this),
    getWorkspaceSession: (list) => this.getWorkspaceSessionForWorktree(list),
    setWorkspaceSession: (list, session) => this.setWorkspaceSessionForWorktree(list, session)
  })

  /** Startup calls this before attach, so runtime construction stays free of persistence reads. */
  rehydrateClientHostedBrowserPages(): void {
    this.clientBrowserPageSaves.rehydrate()
  }

  getLocalProvider(): IPtyProvider | null {
    return this.getLocalProviderFn ? this.getLocalProviderFn() : null
  }

  protected readonly removalPtys = new WorktreeRemovalPtyStop({
    runtime: this,
    getLocalProvider: () => this.getLocalProvider(),
    getOnPtyStopped: () => this.onPtyStopped
  })

  getStatsSummary(): StatsSummary | null {
    return this.stats?.getSummary() ?? null
  }

  getMemorySnapshot(): Promise<MemorySnapshot> {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    return collectMemorySnapshot(this.store)
  }

  readonly clientUi = new RuntimeClientUi({
    getStore: () => this.store,
    getWindowId: () => this.authoritativeWindowId
  })

  getUIState(): PersistedUIState {
    return this.clientUi.read()
  }

  updateUIState(updates: Partial<PersistedUIState>): PersistedUIState {
    return this.clientUi.update(updates)
  }

  recordFeatureInteraction(id: FeatureInteractionId): PersistedUIState {
    return this.clientUi.recordFeatureInteraction(id)
  }

  getCommittedTrustedOrcaHooks(): PersistedTrustedOrcaHooks {
    return this.clientUi.readCommittedHookTrust()
  }

  getWorkspaceSessionForHost(hostId: ExecutionHostId): WorkspaceSessionState | null {
    return this.store?.getWorkspaceSession?.(hostId) ?? null
  }

  /** The live desktop window's Agents-list verdicts; null with no window, so worktree.ps falls back to host marks. */
  readonly agentList = new AgentListVerdictMirror((p) => this.emitAgentListChanged(p))

  protected emitAgentListChanged(paneKeys: ReadonlySet<string> | null): void {
    const botIds = this.agentListChangedBotIds(paneKeys)
    this.emitClientEvent(
      botIds ? { type: 'agentListChanged', botIds } : { type: 'agentListChanged' }
    )
  }

  /** Bots whose chats' unread marks these panes may move; undefined when any bot's may have moved. */
  protected abstract agentListChangedBotIds(
    paneKeys: ReadonlySet<string> | null
  ): string[] | undefined

  protected wireActivityMarkChanges(): void {
    publishEveryonesActivityMarkChanges(this.store, (event, paneKeys) => {
      this.emitClientEvent(event)
      if (!event.accountId) {
        this.agentList.noteMarksChanged(paneKeys ?? null)
      }
    })
  }

  /** The host's activity marks while no window owns verdicts (not even withheld during reload); null otherwise. */
  readWindowlessMarks(): ActivityMarks | null {
    if (this.agentList.hasPublication()) {
      return null
    }
    return activityMarkRegistryForStore(this.store)?.marks() ?? null
  }

  /** Applies through the window's own Activity actions and keeps the verdicts it answers with, so the next worktree.ps already shows them. */
  async applyAgentPaneActivity(change: AgentPaneActivityChange): Promise<void> {
    if (!this.notifier?.applyAgentPaneActivity) {
      throw new Error('agent_activity_needs_desktop_window')
    }
    this.agentList.set(await this.notifier.applyAgentPaneActivity(change))
  }

  getClientSettings() {
    return this.clientSettings.get()
  }

  /** The "New projects open on" host, which desktop's Linear and Jira pages read from. */
  getClientDefaultScopeHost(): ExecutionHostId {
    return getSettingsFocusedExecutionHostId(this.store?.getSettings?.())
  }
}
import { WORKSPACE_PROVIDER_CREATE_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
