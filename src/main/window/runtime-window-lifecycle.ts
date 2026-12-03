import {
  registerSleepingMailAvailability,
  resumeSleepingAgentsInWindow
} from './renderer-relays/sleeping-mail-window-relay'

import { ipcMain, type BrowserWindow } from 'electron'

import type { CreateWorktreeResult } from '../../shared/worktree/create-types'
import type { WorktreeStartupLaunch } from '../../shared/worktree/creation/launch-types'
import type { RuntimeMobileSessionTabMove } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runWorktreeChangeInvalidators } from '../ipc/worktrees/listing/worktree-change-invalidators'
import { agentLaunchWindowNotices } from './renderer-relays/agent-launch-tab-publish-relay'
import { requestAgentPaneActivityFromRenderer } from './renderer-relays/agent-pane-activity-relay'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerRendererDocumentNavigation } from './security/renderer-document-navigation'
import { requestSessionTabCloseFromRenderer } from './renderer-relays/session-tab-close-request-relay'
import { requestTerminalPaneMoveFromRenderer } from './renderer-relays/terminal-pane-move-request-relay'
import { revealTerminalPaneInWindow } from './renderer-relays/terminal-pane-reveal-relay'
import { revealTerminalSessionInHoldingWindow } from './renderer-relays/terminal-session-reveal-relay'
import { requestTerminalTabCloseFromRenderer } from './renderer-relays/terminal-tab-close-request-relay'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type { AgentListVerdictUpdate } from '../../shared/agent-status/presentation/agent-list-status'
import { addFanoutListener } from '../runtime/events/event-listener-fanout'
import { createRuntimeTrackedWindowSet } from './runtime-tracked-windows'

let runtimeNotifierTokenCounter = 0
let activeRuntimeNotifierToken: number | null = null
let activeTrackedWindowsDispose: (() => void) | null = null

export function registerRuntimeWindowLifecycle(
  mainWindow: BrowserWindow,
  runtime: OrcaRuntimeService
): void {
  activeTrackedWindowsDispose?.()
  activeTrackedWindowsDispose = null
  const notifierToken = ++runtimeNotifierTokenCounter
  activeRuntimeNotifierToken = notifierToken
  const trackedWindows = createRuntimeTrackedWindowSet({
    mainWindow,
    runtime,
    isActive: () => activeRuntimeNotifierToken === notifierToken,
    onAllClosed: () => {
      // Clear window-capturing notifier closures during windowless gaps to release destroyed graphs.
      runtime.setNotifier(null)
      activeRuntimeNotifierToken = null
      activeTrackedWindowsDispose = null
    }
  })
  activeTrackedWindowsDispose = trackedWindows.disposeSubscription
  const mainWebContents = mainWindow.webContents
  const rendererNotifications = trackedWindows.main.notifications
  const send = rendererNotifications.send
  runtime.setNotifier({
    worktreesChanged: (repoId, renamed, options) => {
      // Invalidate scan TTLs before notifying renderer or its immediate read can return stale mutation results.
      if (options?.invalidateGitScans !== false) {
        runWorktreeChangeInvalidators(repoId)
      }
      send('worktrees:changed', renamed ? { repoId, renamed } : { repoId })
    },
    // Why: interim transport for the workspaceMetadata set record; the record shape, not this channel, is the contract.
    workspaceMetadataSet: (set) => send('worktrees:metadataSet', set),
    worktreeBaseStatus: (event) => send('worktree:baseStatus', event),
    worktreeRemoteBranchConflict: (event) => send('worktree:remoteBranchConflict', event),
    reposChanged: () => send('repos:changed'),
    browserProfilesChanged: () => send('browser:session:profilesChanged'),
    automationsChanged: (payload) => send('automations:changed', payload),
    botsChanged: (scope) => send('bots:changed', scope),
    orchestrationSessionWorkersChanged: (sessionId) =>
      send('runtime:orchestrationSessionWorkersChanged', { sessionId }),
    peerMailReturned: () => send('runtime:peerMailReturned'),
    mcpServersChanged: () => send('runtime:mcpServersChanged'),
    workspaceCleanupRunFinished: (run) => send('workspaceCleanup:runFinished', run),
    activateWorktree: (
      repoId,
      worktreeId,
      setup?: CreateWorktreeResult['setup'],
      startup?: WorktreeStartupLaunch,
      defaultTabs?: CreateWorktreeResult['defaultTabs'],
      providesInitialSurface?: boolean
    ) =>
      send('ui:activateWorktree', {
        repoId,
        worktreeId,
        ...(setup ? { setup } : {}),
        ...(startup ? { startup } : {}),
        ...(defaultTabs ? { defaultTabs } : {}),
        ...(providesInitialSurface ? { providesInitialSurface } : {})
      }),
    createTerminal: (worktreeId, opts) =>
      send('ui:createTerminal', {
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
        sendToWindow: trackedWindows.sendToDeliveryWindow,
        resolveTarget: {
          mainWindow,
          listWorktreePtyIds: (id) => runtime.listPtyIdsForWorktree(id),
          reportingWindowId: (id) => runtime.windowIdReportingWorkspace(id),
          windowById: trackedWindows.windowById,
          fallbackFullWindow: trackedWindows.fallbackFullWindow
        }
      }),
    ...agentLaunchWindowNotices(mainWindow, send),
    restartOffersChanged: () => send('agentStatus:restartOffersChanged', {}),
    resolveLegacyWorkerTerminalRecovery: (paneKey, resolution, ptyId) =>
      send('agentStatus:legacyWorkerTerminalRecovery', {
        paneKey,
        resolution,
        ...(ptyId ? { ptyId } : {})
      }),
    splitTerminal: (tabId, paneRuntimeId, opts) => {
      send('ui:splitTerminal', {
        tabId,
        paneRuntimeId,
        direction: opts.direction,
        command: opts.command,
        ...(opts.env ? { env: opts.env } : {}),
        worktreeId: opts.worktreeId,
        sourceLeafId: opts.sourceLeafId,
        telemetrySource: opts.telemetrySource,
        newLeafId: opts.newLeafId,
        ...(opts.activate === false ? { activate: false } : {})
      })
    },
    renameTerminal: (tabId, title, options) =>
      send('ui:renameTerminal', { tabId, title, ...options }),
    setPaneTitle: (tabId, leafId, title) => send('ui:setPaneTitle', { tabId, leafId, title }),
    focusTerminal: (tabId, worktreeId, leafId) =>
      send('ui:focusTerminal', { tabId, worktreeId, leafId }),
    revealTerminalPane: (target) => revealTerminalPaneInWindow(mainWindow, target),
    focusEditorTab: (tabId, worktreeId, options) =>
      send('ui:focusEditorTab', { tabId, worktreeId, ...options }),
    closeSessionTab: (tabId, worktreeId) =>
      requestSessionTabCloseFromRenderer(mainWindow, tabId, worktreeId),
    moveSessionTab: (worktreeId: string, move: RuntimeMobileSessionTabMove) =>
      send('ui:moveSessionTab', { worktreeId, ...move }),
    movePaneToNewTab: (move) => requestTerminalPaneMoveFromRenderer(mainWindow, move),
    openFile: (worktreeId, filePath, relativePath, runtimeEnvironmentId?, navigation?, position?) =>
      send('ui:openFileFromMobile', {
        worktreeId,
        filePath,
        relativePath,
        runtimeEnvironmentId,
        ...(navigation ? { navigation } : {}),
        ...(position ? { position } : {})
      }),
    revealEditorTab: (reveal) => send('ui:revealEditorTabFromRuntime', reveal),
    openDiff: (
      worktreeId,
      filePath,
      relativePath,
      staged,
      runtimeEnvironmentId?,
      navigation?,
      oldPath?
    ) =>
      send('ui:openDiffFromMobile', {
        worktreeId,
        filePath,
        relativePath,
        staged,
        runtimeEnvironmentId,
        ...(navigation ? { navigation } : {}),
        ...(oldPath ? { oldPath } : {})
      }),
    closeTerminal: (tabId) => send('ui:closeTerminal', { kind: 'tab', tabId }),
    closeTerminalPane: (tabId, leafId) => send('ui:closeTerminal', { kind: 'pane', tabId, leafId }),
    closeTerminalTab: (tabId, options) =>
      requestTerminalTabCloseFromRenderer(mainWindow, tabId, options),
    workspaceSleepChanged: (notice) => send('ui:workspaceSleep', notice),
    sleepingMailChanged: (change) => send('ui:sleepingMailChanged', change),
    resumeSleepingAgents: (...wake) => resumeSleepingAgentsInWindow(mainWindow, send, ...wake),
    applyAgentPaneActivity: (change) => requestAgentPaneActivityFromRenderer(mainWindow, change),
    terminalFitOverrideChanged: (ptyId, mode, cols, rows) =>
      send('runtime:terminalFitOverrideChanged', { ptyId, mode, cols, rows }),
    terminalDriverChanged: (ptyId, driver) =>
      send('runtime:terminalDriverChanged', { ptyId, driver }),
    nativeChatLaunchDraftResolved: (tabId, resolution) =>
      send('runtime:nativeChatLaunchDraftResolved', { tabId, ...resolution }),
    browserDriverChanged: (browserPageId, driver) =>
      send('runtime:browserDriverChanged', { browserPageId, driver }),
    browserRemoteViewersChanged: (browserPageId, hasRemoteViewers) =>
      send('runtime:browserRemoteViewersChanged', { browserPageId, hasRemoteViewers }),
    clientHostedBrowserRowsChanged: (event) =>
      send('runtime:clientHostedBrowserRowsChanged', event),
    accountSelectedElsewhere: (agent, change) => send(`${agent}Accounts:selectedElsewhere`, change)
  })
  const detachClientNotices = runtime.onClientEvent(
    (event) => {
      if (event.type === 'linearLinkedIssueUpdated') {
        send('linear:linkedIssueUpdated', event)
      } else if (ORCA_SIDEBAR_INPUTS_IS_MAIN && event.type === 'sidebarInputsChanged') {
        send('runtime:sidebarInputsChanged', event)
      }
    },
    { consumesTerminalSideEffects: false }
  )
  // Only this window's live document speaks for the Agents list; a gone one leaves no verdicts behind.
  const releaseAgentListVerdicts = addFanoutListener(
    ipcMain,
    'agentStatus:listVerdicts',
    (event: Electron.IpcMainEvent, update: AgentListVerdictUpdate | null) => {
      if (event.sender === mainWebContents && event.senderFrame === mainWebContents.mainFrame) {
        runtime.applyAgentListUpdate(update)
      }
    }
  )
  const releaseSleepingMailAvailability = registerSleepingMailAvailability(mainWindow, runtime)
  registerRendererDocumentNavigation(mainWebContents, () => {
    rendererNotifications.onMainFrameReloadStarted()
    runtime.withholdAgentList()
    const fence = runtime.markRendererReloading(mainWindow.id)
    return () => {
      if (fence && runtime.markRendererReloadCancelled(mainWindow.id, fence)) {
        rendererNotifications.onMainFrameReloadCancelled()
      }
      // The surviving document only re-sends on change.
      runtime.restoreAgentList()
    }
  })
  mainWebContents.on('did-finish-load', () => {
    rendererNotifications.onMainFrameLoadFinished()
    // Sleeping-mail changes sent while the page loaded were dropped.
    runtime.resendSleepingMailWorktrees()
  })
  mainWebContents.on('render-process-gone', () => {
    rendererNotifications.onRendererProcessGone()
    runtime.setAgentListPublication(null)
  })
  mainWindow.on('closed', () => {
    detachClientNotices()
    releaseAgentListVerdicts()
    releaseSleepingMailAvailability()
    runtime.setAgentListPublication(null)
    rendererNotifications.close()
    runtime.markGraphUnavailable(mainWindow.id)
    trackedWindows.removeMainWindow()
  })
}
