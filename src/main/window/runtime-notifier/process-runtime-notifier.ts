import type { RuntimeMobileSessionTabMove } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { OWNERSHIP_CREATED_ELSEWHERE_CHANNEL } from '../../../shared/window-ownership/window-ownership-contracts'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { runWorktreeChangeInvalidators } from '../../workspaces/catalog/worktree-change-invalidators'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { agentLaunchWindowNotices } from '../renderer-relays/agent-launch-tab-publish-relay'
import { requestAgentPaneActivityFromRenderer } from '../renderer-relays/agent-pane-activity-relay'
import { requestSessionTabCloseFromRenderer } from '../renderer-relays/session-tab-close-request-relay'
import { resumeSleepingAgentsInWindow } from '../renderer-relays/sleeping-mail-window-relay'
import { requestTerminalPaneMoveFromRenderer } from '../renderer-relays/terminal-pane-move-request-relay'
import { revealTerminalPaneInWindow } from '../renderer-relays/terminal-pane-reveal-relay'
import { revealTerminalSessionInHoldingWindow } from '../renderer-relays/terminal-session-reveal-relay'
import { requestTerminalTabCloseFromRenderer } from '../renderer-relays/terminal-tab-close-request-relay'
import {
  createRuntimeNotifierTargets,
  type ProcessRuntimeNotifierState,
  type RuntimeNotifierWindowsPort
} from './runtime-notifier-targets'

const notifierStateByRuntime = new WeakMap<OrcaRuntimeService, ProcessRuntimeNotifierState>()

export function ensureProcessRuntimeNotifier(
  runtime: OrcaRuntimeService,
  windows: RuntimeNotifierWindowsPort
): ProcessRuntimeNotifierState {
  const existing = notifierStateByRuntime.get(runtime)
  if (existing) {
    existing.windows = windows
    return existing
  }
  const state: ProcessRuntimeNotifierState = {
    windows,
    detachClientEvents: () => {}
  }
  notifierStateByRuntime.set(runtime, state)
  const targets = createRuntimeNotifierTargets(runtime, state)

  // Process-scoped runtime notifier: resolves targets dynamically without capturing a single window.
  runtime.parts.window.setNotifier({
    worktreesChanged: (repoId, renamed, options) => {
      if (options?.invalidateGitScans !== false) {
        runWorktreeChangeInvalidators(repoId)
      }
      targets.sendToAllFull('worktrees:changed', renamed ? { repoId, renamed } : { repoId })
    },
    workspaceMetadataSet: (set) => targets.sendToAllFull('worktrees:metadataSet', set),
    reposChanged: () => targets.sendToAllFull('repos:changed'),
    browserProfilesChanged: () => targets.sendToAllFull('browser:session:profilesChanged'),
    automationsChanged: (payload) => targets.sendToAllFull('automations:changed', payload),
    botsChanged: (scope) => targets.sendToAllFull('bots:changed', scope),
    orchestrationSessionWorkersChanged: (sessionId) =>
      targets.sendToAllFull('runtime:orchestrationSessionWorkersChanged', { sessionId }),
    peerMailReturned: () => targets.sendToAllFull('runtime:peerMailReturned'),
    mcpServersChanged: () => targets.sendToAllFull('runtime:mcpServersChanged'),
    threadsChanged: () => targets.sendToAllFull('runtime:threadsChanged'),
    workspaceCleanupRunFinished: (run) =>
      targets.sendToAllFull('workspaceCleanup:runFinished', run),
    codexHistorySizeChanged: () =>
      targets.sendToAllFull('workspaceCleanup:codexHistorySizeChanged'),
    restartOffersChanged: () => targets.sendToAllFull('agentStatus:restartOffersChanged', {}),
    resolveLegacyWorkerTerminalRecovery: (paneKey, resolution, ptyId) =>
      targets.sendToAllFull('agentStatus:legacyWorkerTerminalRecovery', {
        paneKey,
        resolution,
        ...(ptyId ? { ptyId } : {})
      }),
    sleepingMailChanged: (change) => targets.sendToAllFull('ui:sleepingMailChanged', change),
    accountSelectedElsewhere: (agent, change) =>
      targets.sendToAllFull(`${agent}Accounts:selectedElsewhere`, change),

    worktreeBaseStatus: (event) =>
      targets.sendToWorktreeOwner(event.worktreeId, 'worktree:baseStatus', event),
    worktreeRemoteBranchConflict: (event) =>
      targets.sendToWorktreeOwner(event.worktreeId, 'worktree:remoteBranchConflict', event),
    activateWorktree: (
      repoId,
      worktreeId,
      setup,
      startup,
      defaultTabs,
      providesInitialSurface,
      context
    ) => {
      const ws = runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId, context?.hostId)
      const ownerKey = runtime.parts.window.windowOwnership.ownerOf(ws)
      if (context?.fromCreate) {
        const originWindowKey = context.creatorWindowKey ?? MAIN_WINDOW_KEY
        if (originWindowKey !== ownerKey) {
          targets.sendToWindow(
            targets.resolveLiveWindow(originWindowKey),
            OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
            { workspace: ws, windowKey: ownerKey }
          )
          return false
        }
      }
      return targets.sendToWorkspaceOwner(ws, 'ui:activateWorktree', {
        repoId,
        worktreeId,
        ...(context?.hostId ? { executionHostId: context.hostId } : {}),
        ...(context?.allowRuntimeEnvironment ? { allowRuntimeEnvironment: true } : {}),
        ...(setup ? { setup } : {}),
        ...(startup ? { startup } : {}),
        ...(defaultTabs ? { defaultTabs } : {}),
        ...(providesInitialSurface ? { providesInitialSurface } : {})
      })
    },
    createTerminal: (worktreeId, opts) =>
      targets.sendToWorktreeOwner(worktreeId, 'ui:createTerminal', {
        worktreeId,
        command: opts.command,
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.env ? { env: opts.env } : {}),
        title: opts.title,
        ...(opts.presentation ? { presentation: opts.presentation } : {})
      }),
    revealTerminalSession: (worktreeId, opts) =>
      revealTerminalSessionInHoldingWindow({
        worktreeId,
        opts,
        sendToWindow: (target, channel, payload) =>
          state.windows.sendToWindow(target, channel, payload),
        resolveTarget: targets.revealTargetArgs(),
        replySource: state.windows.replySource
      }),
    ...agentLaunchWindowNotices(targets),
    splitTerminal: (tabId, paneRuntimeId, opts) => {
      const payload = {
        tabId,
        paneRuntimeId,
        direction: opts.direction,
        command: opts.command,
        ...(opts.env ? { env: opts.env } : {}),
        worktreeId: opts.worktreeId,
        sourceLeafId: opts.sourceLeafId,
        ...(opts.equalize !== undefined ? { equalize: opts.equalize } : {}),
        telemetrySource: opts.telemetrySource,
        newLeafId: opts.newLeafId,
        ...(opts.activate === false ? { activate: false } : {})
      }
      if (opts.worktreeId) {
        targets.sendToWorktreeTabOwner(opts.worktreeId, tabId, 'ui:splitTerminal', payload)
      } else {
        targets.sendToTabOwner(tabId, 'ui:splitTerminal', payload)
      }
    },
    terminalSplitEqualized: (worktreeId, tabId) =>
      targets.sendToWorktreeTabOwner(worktreeId, tabId, 'ui:terminalSplitEqualized'),
    focusTerminal: (tabId, worktreeId, leafId) =>
      targets.sendTabEvent('ui:focusTerminal', { tabId, worktreeId, leafId }),
    revealTerminalPane: (target) => {
      const { worktreeId, tabId, executionHostId } = target
      const ownerWindow = tabId
        ? targets.resolveWindowForWorktreeTab(worktreeId, tabId, executionHostId)
        : targets.resolveWindowForWorktree(worktreeId, executionHostId)
      return ownerWindow
        ? revealTerminalPaneInWindow(ownerWindow, target, state.windows.replySource, () =>
            state.windows.raiseWindow(ownerWindow)
          )
        : Promise.resolve(false)
    },
    focusEditorTab: (tabId, worktreeId, options) =>
      targets.sendToWorktreeTabOwner(worktreeId, tabId, 'ui:focusEditorTab', {
        tabId,
        worktreeId,
        ...options
      }),
    closeSessionTab: (tabId, worktreeId, options) => {
      const ownerWindow = targets.resolveWindowForWorktreeTab(worktreeId, tabId)
      return ownerWindow
        ? requestSessionTabCloseFromRenderer(
            ownerWindow,
            tabId,
            worktreeId,
            state.windows.replySource,
            options
          )
        : Promise.reject(new Error('renderer_unavailable'))
    },
    moveSessionTab: (worktreeId: string, move: RuntimeMobileSessionTabMove) =>
      targets.sendToWorktreeOwner(worktreeId, 'ui:moveSessionTab', { worktreeId, ...move }),
    movePaneToNewTab: (move) => {
      const ownerWindow = targets.resolveWindowForWorktreeTab(move.worktreeId, move.sourceTabId)
      return ownerWindow
        ? requestTerminalPaneMoveFromRenderer(ownerWindow, move, state.windows.replySource)
        : Promise.reject(new Error('renderer_unavailable'))
    },
    openFile: (worktreeId, filePath, relativePath, runtimeEnvironmentId?, navigation?, position?) =>
      targets.sendToWorktreeFileOwner(worktreeId, 'ui:openFileFromMobile', {
        worktreeId,
        filePath,
        relativePath,
        runtimeEnvironmentId,
        ...(navigation ? { navigation } : {}),
        ...(position ? { position } : {})
      }),
    revealEditorTab: (reveal) => targets.sendTabEvent('ui:revealEditorTabFromRuntime', reveal),
    openDiff: (
      worktreeId,
      filePath,
      relativePath,
      staged,
      runtimeEnvironmentId?,
      navigation?,
      options?
    ) =>
      targets.sendToWorktreeFileOwner(worktreeId, 'ui:openDiffFromMobile', {
        worktreeId,
        filePath,
        relativePath,
        staged,
        runtimeEnvironmentId,
        ...(navigation ? { navigation } : {}),
        ...(options?.oldPath ? { oldPath: options.oldPath } : {}),
        ...(options?.preview ? { preview: true } : {})
      }),
    workspaceSleepChanged: targets.sendWorkspaceSleep,
    resumeSleepingAgents: (worktreeId, paneKey, prepareOnly, launchToken) => {
      const ownerWindow = targets.resolveWindowForWorktreePane(worktreeId, paneKey)
      if (!ownerWindow) {
        return paneKey ? Promise.reject(new Error('renderer_unavailable')) : undefined
      }
      return resumeSleepingAgentsInWindow(
        ownerWindow,
        (channel, payload) => targets.sendToWindow(ownerWindow, channel, payload),
        state.windows.replySource,
        worktreeId,
        paneKey,
        prepareOnly,
        launchToken
      )
    },
    clientHostedBrowserRowsChanged: (rows) =>
      targets.sendToWorktreeOwner(rows.worktreeId, 'runtime:clientHostedBrowserRowsChanged', rows),

    renameTerminal: (tabId, title, _worktreeId, options) =>
      targets.sendToTabOwner(tabId, 'ui:renameTerminal', { tabId, title, ...options }),
    setPaneTitle: (tabId, leafId, title) =>
      targets.sendToTabOwner(tabId, 'ui:setPaneTitle', { tabId, leafId, title }),
    closeTerminal: (tabId) =>
      targets.sendToTabOwner(tabId, 'ui:closeTerminal', { kind: 'tab', tabId }),
    closeTerminalPane: (tabId, leafId, _worktreeId, equalize) =>
      targets.sendToTabOwner(tabId, 'ui:closeTerminal', { kind: 'pane', tabId, leafId, equalize }),
    closeTerminalTab: (tabId, _worktreeId, options) => {
      const ownerWindow = targets.resolveWindowForTab(tabId)
      return ownerWindow
        ? requestTerminalTabCloseFromRenderer(
            ownerWindow,
            tabId,
            state.windows.replySource,
            options
          )
        : Promise.reject(new Error('renderer_unavailable'))
    },
    terminalFitOverrideChanged: (ptyId, mode, cols, rows) =>
      targets.sendToPtyOwner(ptyId, 'runtime:terminalFitOverrideChanged', {
        ptyId,
        mode,
        cols,
        rows
      }),
    terminalDriverChanged: (ptyId, driver) =>
      targets.sendToPtyOwner(ptyId, 'runtime:terminalDriverChanged', { ptyId, driver }),
    nativeChatLaunchDraftResolved: (tabId, resolution) =>
      targets.sendToTabOwner(tabId, 'runtime:nativeChatLaunchDraftResolved', {
        tabId,
        ...resolution
      }),
    browserDriverChanged: (browserPageId, driver) =>
      targets.sendToBrowserPageOwner(browserPageId, 'runtime:browserDriverChanged', {
        browserPageId,
        driver
      }),
    browserRemoteViewersChanged: (browserPageId, hasRemoteViewers) =>
      targets.sendToBrowserPageOwner(browserPageId, 'runtime:browserRemoteViewersChanged', {
        browserPageId,
        hasRemoteViewers
      }),
    emulatorAutoAttach: (worktreeId, info, openTab, split) =>
      targets.sendToWorktreeOwner(worktreeId, 'ui:emulatorAutoAttach', {
        worktreeId,
        info,
        ...(openTab === false ? { openTab } : {}),
        ...(split ? { split } : {})
      }),
    emulatorPaneFocus: (worktreeId) =>
      targets.sendToWorktreeOwner(worktreeId, 'emulator:pane-focus', { worktreeId }),
    emulatorSessionEnded: (worktreeId, deviceUdid, deviceStopped) =>
      targets.sendToWorktreeOwner(worktreeId, 'emulator:session-ended', {
        worktreeId,
        deviceUdid,
        deviceStopped
      }),
    applyAgentPaneActivity: (change) => {
      const mainWin = targets.resolveLiveWindow(MAIN_WINDOW_KEY)
      return mainWin
        ? requestAgentPaneActivityFromRenderer(mainWin, change, state.windows.replySource)
        : Promise.reject(new Error('renderer_unavailable'))
    }
  })

  state.detachClientEvents = runtime.parts.events.clientEvents.on(
    (event) => {
      if (event.type === 'linearLinkedIssueUpdated') {
        targets.sendToAllFull('linear:linkedIssueUpdated', event)
      } else if (ORCA_SIDEBAR_INPUTS_IS_MAIN && event.type === 'sidebarInputsChanged') {
        targets.sendToAllFull('runtime:sidebarInputsChanged', event)
      }
    },
    { consumesTerminalSideEffects: false }
  )

  return state
}

/** Clear the runtime notifier when all tracked full windows have closed. */
export function clearProcessRuntimeNotifier(runtime: OrcaRuntimeService): void {
  const existing = notifierStateByRuntime.get(runtime)
  if (!existing) {
    return
  }
  existing.detachClientEvents()
  notifierStateByRuntime.delete(runtime)
  runtime.parts.window.setNotifier(null)
}
