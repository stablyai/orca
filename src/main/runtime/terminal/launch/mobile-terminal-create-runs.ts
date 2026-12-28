import { resolveTerminalStartupCwd } from '#shared/shell/launch/terminal-startup-cwd'
import { floatingCreateCwd } from '../../../workspaces/paths/floating-workspace-directory'
import { assertMobileTerminalShellSupported } from './mobile-terminal-shell-refusal'
import { anchorTabOfCreate, mainPlacedAfter } from './mobile-terminal-create-anchor'
import { applyRemoteViewerLaunchEnv } from './remote-viewer-launch-env'
import { deterministicAgentSessionUuid } from './runtime-agent-launch-resolution'
import { windowOwns } from '../../session-tabs/person/person-workspace-target'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import {
  MOBILE_TERMINAL_SURFACE_TIMEOUT_MS,
  MOBILE_TERMINAL_READY_FALLBACK_MS
} from '../view/terminal-surface-deadlines'
import { isReadyMobileTerminalSurface } from '../view/mobile-terminal-surface-readiness'
import { noteCallerOpenedTerminal } from '../../rpc/server/pairing/paired-terminal-creators'
import { isClientDisconnectedError } from '../../client/runtime-client-disconnect'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { ResolveTerminalLaunchScope } from './terminal-workspace-launch-target'
import type {
  RuntimeMobileSessionTabsSnapshot,
  RuntimeMobileSessionCreateTerminalResult
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileTerminalCommands } from './mobile-terminal-startup'
import type { MobileChatForkCreation } from './mobile-terminal-chat-fork-create'
import type { OwnedMobileTerminals } from './owned-mobile-terminals'
import type { MobileTerminalSurfaces } from '../view/mobile-terminal-surfaces'
import type { RendererTerminalRescue } from '../../session-tabs/restoration/renderer-session-terminal-rescue'
import type { MainLayoutTabMoves } from '../../session-tabs/layout/main-layout-session-tab-move'
import type { PendingMobileTerminalCreate } from '../../construction/runtime-session-state-types'
import type { MobileTerminalCreateOptions } from './mobile-terminal-create-options'

export type MobileTerminalCreateRunsHost = {
  getStore(): RuntimeStore | null
  getNotifier(): Pick<RuntimeNotifier, 'focusTerminal' | 'closeTerminal'> | null
  captureReadyGraphEpoch(): number
  assertStableReadyGraph(expectedGraphEpoch: number): void
  resolveLaunchScope: ResolveTerminalLaunchScope
  hydrateTabList(worktreeId: string): void
  getSnapshot(worktreeId: string): RuntimeMobileSessionTabsSnapshot | undefined
  getAvailableWindowId(): number | null
  renameTerminal(handle: string, title: string): Promise<unknown>
}

type MobileTerminalCreateRunsParts = {
  commands: RuntimeMobileTerminalCommands
  chatForks: MobileChatForkCreation
  ownedTerminals: Pick<OwnedMobileTerminals, 'create'>
  surfaces: MobileTerminalSurfaces
  rescue: RendererTerminalRescue
  tabMoves: MainLayoutTabMoves
  /** Creates the window has yet to show, by workspace and tab: their terminals are published from main. */
  pendingCreates: Map<string, PendingMobileTerminalCreate>
}

/** Runs one create for a paired client: in the window when one shows the workspace, else in main. */
export class MobileTerminalCreateRuns {
  constructor(
    private readonly host: MobileTerminalCreateRunsHost,
    private readonly parts: MobileTerminalCreateRunsParts
  ) {}

  async run(
    worktreeSelector: string,
    opts: MobileTerminalCreateOptions = {}
  ): Promise<RuntimeMobileSessionCreateTerminalResult> {
    const pairedCreate = Boolean(opts.clientNavigationId)
    const graphEpoch = this.host.captureReadyGraphEpoch()
    // The paired client's own create: its user's act, as every start below.
    const workspace = await this.host.resolveLaunchScope(worktreeSelector, undefined, {
      wslUserAct: true
    })
    const worktreeId = workspace.id
    // The tab list it joins: a teammate's own workspace in their agent's Home, else the one it runs in.
    const list = opts.tabList ?? worktreeId
    const cwd = resolveTerminalStartupCwd(
      workspace.path,
      floatingCreateCwd(this.host.getStore(), workspace, opts.cwd)
    )
    assertMobileTerminalShellSupported(this.host.getStore(), workspace, opts.shellOverride, cwd)
    this.host.hydrateTabList(list)
    // Older mobile clients optimistically append; match until they advertise grouped placement.
    const requestedAfterTabId = opts.afterTabId
    const afterTabId =
      opts.clientNavigationId && opts.supportsSplitGroupPlacement === false
        ? undefined
        : requestedAfterTabId
    if (opts.sourceChatFork || opts.sourceChatImport) {
      const created = await this.parts.chatForks.create({
        workspace,
        worktreeId,
        list,
        opts,
        afterTabId,
        graphEpoch
      })
      // Not every agent's CLI takes a name, so the chosen one titles its tab too.
      const title = opts.forkName?.trim()
      if (title && typeof created.tab.terminal === 'string') {
        try {
          await this.host.renameTerminal(created.tab.terminal, title)
          // The phone titles the new terminal from this reply, captured before the rename.
          return { ...created, tab: { ...created.tab, title, customTitle: title } }
        } catch (error) {
          console.warn('[mobile-chat-fork] naming the fork tab failed:', error)
        }
      }
      return created
    }
    const afterDesktopTabId = anchorTabOfCreate(
      this.host.getSnapshot(list)?.tabs,
      requestedAfterTabId,
      afterTabId !== undefined
    )
    const startupCommand = applyRemoteViewerLaunchEnv(
      await this.parts.commands.resolveLaunch(workspace, opts),
      opts.terminalImageViewerSupported
    )
    this.host.assertStableReadyGraph(graphEpoch)
    if (opts.signal?.aborted) {
      throw new Error('client_disconnected')
    }
    if (opts.clientMutationId && startupCommand.command && startupCommand.launchAgent === 'qoder') {
      const clientIdentity = opts.clientNavigationId ?? 'local'
      const seed = `${clientIdentity}\0${worktreeId}\0${opts.clientMutationId}`
      // A command-bearing retry must reconcile the owning PTY before delivering the resume again.
      return await this.parts.ownedTerminals.create(list, opts.activate !== false, afterTabId, {
        // The paired client's own create: its user's act.
        wslUserAct: true,
        ...startupCommand,
        ...(opts.trustWorktreeId ? { trustWorktreeId: opts.trustWorktreeId } : {}),
        cwd,
        identity: {
          tabId: deterministicAgentSessionUuid(`mobile-qoder-tab\0${seed}`),
          leafId: deterministicAgentSessionUuid(`mobile-qoder-leaf\0${seed}`)
        },
        createMutation: { clientIdentity, id: opts.clientMutationId },
        viewMode: opts.viewMode,
        targetGroupId: opts.targetGroupId,
        supportsSplitGroupPlacement: opts.supportsSplitGroupPlacement,
        signal: opts.signal
      })
    }
    const windowId = windowOwns(list) ? this.host.getAvailableWindowId() : null
    if (windowId === null) {
      return await this.parts.ownedTerminals.create(list, opts.activate !== false, afterTabId, {
        wslUserAct: true,
        command: startupCommand.command,
        ...(opts.shellOverride ? { shellOverride: opts.shellOverride } : {}),
        cwd,
        env: startupCommand.env,
        envToDelete: startupCommand.envToDelete,
        startupCommandDelivery: startupCommand.startupCommandDelivery,
        launchAgent: startupCommand.launchAgent,
        ...(opts.trustWorktreeId ? { trustWorktreeId: opts.trustWorktreeId } : {}),
        viewMode: opts.viewMode,
        targetGroupId: opts.targetGroupId,
        ...mainPlacedAfter(
          () => this.parts.tabMoves.tabOfRow(list, requestedAfterTabId),
          afterDesktopTabId
        ),
        supportsSplitGroupPlacement: opts.supportsSplitGroupPlacement,
        launchConfig: startupCommand.launchConfig,
        appliedSessionOptions: startupCommand.sessionOptions,
        launchRuntime: startupCommand.launchRuntime,
        signal: opts.signal
      })
    }
    const desktop = getRuntimeDesktopSurface()
    if (!desktop.hasLiveRenderer(windowId)) {
      throw new Error('runtime_unavailable')
    }
    const releasePublicationThrottle = pairedCreate
      ? (desktop.holdRendererPublication?.(windowId) ?? (() => {}))
      : () => {}
    try {
      // Disconnect cancels only this wait; preserve the renderer tab/shell for host use and reconnect mirrors (#7718).
      const response = await desktop.requestRenderer<{
        requestId: string
        tabId?: string
        title?: string
        error?: string
      }>(windowId, {
        channel: 'terminal:requestTabCreate',
        replyChannel: 'terminal:tabCreateReply',
        timeoutMs: 10_000,
        timeoutMessage: 'Terminal creation timed out',
        signal: opts.signal,
        abortMessage: 'client_disconnected',
        payload: {
          worktreeId,
          afterTabId: afterDesktopTabId,
          targetGroupId: opts.targetGroupId,
          command: startupCommand.command,
          ...(opts.shellOverride ? { shellOverride: opts.shellOverride } : {}),
          cwd,
          ...(startupCommand.env ? { env: startupCommand.env } : {}),
          ...(startupCommand.envToDelete ? { envToDelete: startupCommand.envToDelete } : {}),
          ...(startupCommand.launchConfig ? { launchConfig: startupCommand.launchConfig } : {}),
          ...(startupCommand.launchAgent ? { launchAgent: startupCommand.launchAgent } : {}),
          ...(startupCommand.sessionOptions
            ? { sessionOptions: startupCommand.sessionOptions }
            : {}),
          ...(opts.trustWorktreeId ? { trustWorktreeId: opts.trustWorktreeId } : {}),
          ...(opts.viewMode ? { viewMode: opts.viewMode } : {}),
          startupCommandDelivery: startupCommand.startupCommandDelivery,
          source: 'runtime-session',
          activate: opts.activate
        }
      })
      if (response.error) {
        throw new Error(response.error)
      }
      const reply = { tabId: response.tabId!, title: response.title ?? '' }

      if (opts.activate !== false) {
        this.host.getNotifier()?.focusTerminal(reply.tabId, worktreeId, null)
      }
      // Register before spawn arrival so registerPty can publish despite stalled graph sync; remove in finally (#7587).
      const pendingCreateKey = `${worktreeId}::${reply.tabId}`
      // Rescue uses the active group; renderer reconciliation later moves the tab into its requested group.
      this.parts.pendingCreates.set(pendingCreateKey, {
        activate: opts.activate !== false,
        paired: pairedCreate,
        selectIfNoActiveTab: true,
        ...(startupCommand.command ? { startupCommand: startupCommand.command } : {}),
        ...(opts.viewMode ? { viewMode: opts.viewMode } : {})
      })
      try {
        // Spawn and tabCreate replies race across IPC channels; publish already-registered PTYs without waiting for graph sync.
        this.parts.surfaces.publishPending(worktreeId, reply.tabId)
        const surface = await this.parts.surfaces.waitFor(worktreeId, reply.tabId, {
          timeoutMs: MOBILE_TERMINAL_SURFACE_TIMEOUT_MS,
          signal: opts.signal
        })
        if (isReadyMobileTerminalSurface(surface)) {
          this.parts.rescue.deliverPendingStartupCommand(worktreeId, reply.tabId)
          // The window spawned it outside this RPC, so the runtime's spawn point never saw the caller.
          noteCallerOpenedTerminal(surface.tab.terminal)
          return surface
        }
        const readySurface = await this.parts.surfaces
          .waitFor(worktreeId, reply.tabId, {
            timeoutMs: MOBILE_TERMINAL_READY_FALLBACK_MS,
            requireReady: true,
            signal: opts.signal
          })
          .catch(() => null)
        if (readySurface) {
          this.parts.rescue.deliverPendingStartupCommand(worktreeId, reply.tabId)
          noteCallerOpenedTerminal(readySurface.tab.terminal)
          return readySurface
        }
        if (opts.signal?.aborted) {
          // Disconnected callers no longer await creation; let renderer publication settle the tab.
          throw new Error('client_disconnected')
        }
        const pendingSurface = this.parts.surfaces.find(worktreeId, reply.tabId)
        if (!pendingSurface) {
          throw new Error('Timed out waiting for terminal surface after creation')
        }
        // Hidden renderers may publish tab shells before spawn; reuse identity so later focus adopts the tab.
        return await this.parts.ownedTerminals.create(
          worktreeId,
          opts.activate !== false,
          afterTabId,
          {
            wslUserAct: true,
            command: startupCommand.command,
            ...(opts.shellOverride ? { shellOverride: opts.shellOverride } : {}),
            cwd,
            env: startupCommand.env,
            envToDelete: startupCommand.envToDelete,
            startupCommandDelivery: startupCommand.startupCommandDelivery,
            identity: { tabId: pendingSurface.tab.parentTabId, leafId: pendingSurface.tab.leafId },
            launchAgent: startupCommand.launchAgent,
            ...(opts.trustWorktreeId ? { trustWorktreeId: opts.trustWorktreeId } : {}),
            viewMode: opts.viewMode,
            targetGroupId: opts.targetGroupId,
            supportsSplitGroupPlacement: opts.supportsSplitGroupPlacement,
            launchConfig: startupCommand.launchConfig,
            appliedSessionOptions: startupCommand.sessionOptions,
            launchRuntime: startupCommand.launchRuntime,
            signal: opts.signal
          }
        )
      } catch (error) {
        // Hidden-renderer publication can time out; rescue only a live-backed tab or rollback would leave a ghost (#7587).
        if (this.parts.rescue.findRegisteredPty(worktreeId, reply.tabId)) {
          const rescued = this.parts.surfaces.publishPending(worktreeId, reply.tabId)
          if (rescued) {
            this.parts.rescue.deliverPendingStartupCommand(worktreeId, reply.tabId)
            return rescued
          }
        }
        // Disconnect or a live backing shell must never trigger tab rollback (#7718).
        if (
          isClientDisconnectedError(error) ||
          this.parts.rescue.hasLiveShell(worktreeId, reply.tabId)
        ) {
          throw error
        }
        // A real spawn/handle failure left no live backing PTY; remove the ghost tab.
        this.host.getNotifier()?.closeTerminal(reply.tabId, worktreeId)
        throw error
      } finally {
        this.parts.pendingCreates.delete(pendingCreateKey)
      }
    } finally {
      releasePublicationThrottle()
    }
  }
}
