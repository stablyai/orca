import type { HostUiReply } from '#shared/rpc-contract/client-ui/client-ui-rpc-results'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { webClipboardWriteRevision } from '@/lib/clipboard/clipboard-copy-order'
import { createWebWorkspaceStatusCache, type WebHostUiReply } from './web-workspace-status-cache'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { subscribeWebWorkspaceSleep } from '../workspaces/web-workspace-sleep-notices'
import { savePastedTextAsWebAgentSessionAttachment } from '../agents/web-pasted-text-upload'
import { createWebExplorerRootSync } from '../workspaces/web-explorer-root-sync'
import { createWebStatusBarCompat, webStatusBarHostKey } from './web-status-bar-compat'
import { sendNewHostUiKeysApart, type UIUpdates } from './web-new-host-ui-keys'
import { createWebJiraFilterStateApi } from '../jira/web-jira-filter-state-api'
import { WEB_PENDING_LINK_API } from './web-pending-link-api'
import { createWebUiNativeWindowApi } from './web-ui-native-window'
import type { PreloadApi } from '../../../../../preload/api-types'
import {
  readWebClipboardPasteContent,
  readWebClipboardText
} from '../clipboard/web-clipboard-paste-content'
import { normalizeFeatureInteractions } from '../../../../../shared/feature-education/interactions/feature-interactions'
import type { FeatureInteractionId } from '../../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { omitPairingLocalUiFields } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import {
  clipboardHasImage,
  performWebSelectionAction,
  readClipboardImageThumbnail,
  saveWebClipboardImageAsTempFile,
  writeWebClipboardImage,
  writeWebSecretClipboardText,
  writeWebClipboardText
} from '../clipboard/web-clipboard-api'
import {
  mergeContextualTourSeenIds,
  mergeFeatureInteractionState,
  mergeHostWebUIState,
  mergeOsc52ClipboardNoticePending,
  mergeWebUIState,
  readLocalWebUIState
} from './web-ui-state'
import { callRuntimeEnvelope } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { UI_STORAGE_KEY, noopUnsubscribe, writeJson } from '../web-storage'
import { writeWebChatReadMarkEdits, type WebChatReadMarks } from './web-chat-read-mark-storage'
import { withClientReadMarkKeys } from '@/runtime/activity-marks/activity-mark-client-pane-key'

export type WebUiApi = NonNullable<PreloadApi['ui']> & {
  setPersistedUIWithAck: (
    updates: UIUpdates,
    marks: Partial<WebChatReadMarks>,
    baseline: WebChatReadMarks
  ) => { marks: WebChatReadMarks; request: Promise<void> }
}

// Capture the responding process before another reply can change the active environment.
function hostUiResult(response: RuntimeRpcResponse<HostUiReply>): WebHostUiReply {
  if (!response.ok) {
    throw new RuntimeRpcCallError(response)
  }
  return { ...response.result, runtimeId: response._meta.runtimeId }
}

/** Combines browser-local preferences with host persistence; acknowledged writes remain distinct from best-effort writes. */
function createWebUiPersistence(): Pick<
  WebUiApi,
  | 'get'
  | 'readHostWorkspaceStatuses'
  | 'acknowledgedWorkspaceStatuses'
  | 'set'
  | 'setWithAck'
  | 'setPersistedUIWithAck'
  | 'recordFeatureInteraction'
  | 'getZoomLevel'
  | 'setZoomLevel'
> {
  const explorerRoots = createWebExplorerRootSync()
  const statusBarCompat = createWebStatusBarCompat()
  const activeHostKey = () => webStatusBarHostKey(requireActiveEnvironmentOrNull())
  const prepareHostUpdates = (updates: UIUpdates) => {
    const environmentId = requireActiveEnvironmentOrNull()?.id
    const hostUpdates = omitPairingLocalUiFields(updates)
    explorerRoots.prepare(environmentId, hostUpdates)
    return { environmentId, hostKey: activeHostKey(), hostUpdates }
  }
  const sendHostUiSet = (hostKey: string | undefined, hostUpdates: UIUpdates) =>
    sendNewHostUiKeysApart(hostUpdates, (updates) =>
      statusBarCompat.send(hostKey, updates, {
        sendRpc: (payload) => callRuntimeEnvelope('ui.set', payload, 15_000).then(hostUiResult),
        isStillActive: () => activeHostKey() === hostKey
      })
    )
  const sendHostUpdatesWithAck = async (updates: UIUpdates) => {
    const { environmentId, hostKey, hostUpdates } = prepareHostUpdates(updates)
    const result = await sendHostUiSet(hostKey, hostUpdates)
    explorerRoots.acknowledge(environmentId, hostUpdates)
    if (
      updates.explorerDisplayRootByWorktree !== undefined &&
      hostUpdates.explorerDisplayRootByWorktree === undefined
    ) {
      throw new Error('Explorer root preference is pending host support')
    }
    return result
  }
  const catalog = createWebWorkspaceStatusCache(activeHostKey)
  const readHostWorkspaceStatuses = async (
    retry = true
  ): Promise<NonNullable<PersistedUIState['workspaceStatuses']>> => {
    const host = activeHostKey()
    const save = catalog.begin()
    const snapshot = await callRuntimeEnvelope('ui.get', undefined, 15_000).then(hostUiResult)
    const statuses = snapshot.ui.workspaceStatuses
    if (!statuses?.length || host !== activeHostKey()) {
      throw new Error('Workspace statuses unavailable for this host')
    }
    const cached = await save('read', statuses, snapshot)
    if (host !== activeHostKey()) {
      throw new Error('The active host changed while reading workspace statuses')
    }
    if (cached === 'refresh') {
      if (!retry) {
        throw new Error('The host restarted while reading workspace statuses')
      }
      return readHostWorkspaceStatuses(false)
    }
    return catalog.read()
  }
  const readLocal = (): PersistedUIState => ({
    ...readLocalWebUIState(),
    workspaceStatuses: catalog.read()
  })
  let zoomLevel = readLocal().uiZoomLevel
  const cacheHostState = (next: PersistedUIState) => {
    try {
      writeJson(UI_STORAGE_KEY, { ...next, workspaceStatuses: undefined })
    } catch (error) {
      console.warn('Could not cache host UI state', error)
    }
    zoomLevel = next.uiZoomLevel
    return next
  }
  const persistLocalUpdates = (updates: UIUpdates): void => {
    const next = mergeWebUIState(readLocal(), updates)
    writeJson(UI_STORAGE_KEY, { ...next, workspaceStatuses: undefined })
    zoomLevel = next.uiZoomLevel
  }
  const persistHostState = async (
    snapshot: WebHostUiReply,
    save: ReturnType<typeof catalog.begin>,
    hostKey: string | undefined
  ) => {
    const incoming = withClientReadMarkKeys(snapshot.ui, requireActiveEnvironmentOrNull()?.id)
    if (
      incoming.workspaceStatuses !== undefined &&
      (await save('read', incoming.workspaceStatuses, snapshot)) === 'refresh' &&
      hostKey === activeHostKey()
    ) {
      await readHostWorkspaceStatuses(false)
    }
    const local = readLocal()
    if (hostKey !== activeHostKey()) {
      return local
    }
    const next = {
      ...mergeHostWebUIState(local, incoming),
      workspaceStatuses: local.workspaceStatuses,
      osc52ClipboardDefaultOnNoticePending: mergeOsc52ClipboardNoticePending(local, incoming),
      featureInteractions: mergeFeatureInteractionState(
        local.featureInteractions,
        incoming.featureInteractions
      ),
      contextualToursSeenIds: mergeContextualTourSeenIds(
        local.contextualToursSeenIds,
        incoming.contextualToursSeenIds
      )
    }
    return cacheHostState(next)
  }
  return {
    readHostWorkspaceStatuses,
    acknowledgedWorkspaceStatuses: catalog.read,
    getZoomLevel: () => zoomLevel,
    setZoomLevel: (level) => {
      zoomLevel = level
    },
    /** Hydrates from the active host after replaying pending roots, falling back to local state on failure or host changes. */
    get: async () => {
      try {
        const environmentId = requireActiveEnvironmentOrNull()?.id
        const hostKey = activeHostKey()
        const save = catalog.begin()
        const result = await callRuntimeEnvelope('ui.get', undefined, 15_000).then(hostUiResult)
        if (hostKey !== activeHostKey()) {
          return readLocal()
        }
        statusBarCompat.observeHostRead(hostKey, result.ui)
        await explorerRoots.read(environmentId, result.ui)
        if (hostKey !== activeHostKey()) {
          return readLocal()
        }
        return await persistHostState(result, save, hostKey)
      } catch {
        return readLocal()
      }
    },
    /** Persists locally first and attempts the host write without propagating offline failures to fire-and-forget callers. */
    set: async (updates) => {
      persistLocalUpdates(updates)
      // Older hosts lack stripping; sending browser runtime:web-* keys would overwrite desktop order.
      const { environmentId, hostKey, hostUpdates } = prepareHostUpdates(updates)
      try {
        await sendHostUiSet(hostKey, hostUpdates)
        explorerRoots.acknowledge(environmentId, hostUpdates)
      } catch {
        // Why: unpaired/offline web clients still need local UI persistence.
      }
    },
    /** Rejects failed or stripped host updates so the diff writer cannot acknowledge preferences the host never received. */
    setWithAck: async (updates) => {
      const { workspaceStatuses, ...other } = updates
      if (Object.keys(other).length) {
        persistLocalUpdates(other)
      }
      if (workspaceStatuses === undefined) {
        await sendHostUpdatesWithAck(updates)
        return
      }
      const host = activeHostKey()
      const save = catalog.begin()
      const result = await sendHostUpdatesWithAck(updates)
      const cached = await save('write', result?.ui?.workspaceStatuses ?? workspaceStatuses, result)
      if (cached === 'refresh' && host === activeHostKey()) {
        await readHostWorkspaceStatuses(false)
      }
      if (host !== activeHostKey()) {
        throw new Error('The active host changed while saving workspace statuses')
      }
    },
    setPersistedUIWithAck: (updates, marks, baseline) => {
      let nextZoomLevel = zoomLevel
      const persisted = readLocalWebUIState((project) =>
        writeWebChatReadMarkEdits(marks, baseline, {
          mergeUI: (stored) => {
            const next = mergeWebUIState(project(stored), updates)
            nextZoomLevel = next.uiZoomLevel
            return next
          }
        })
      )
      zoomLevel = nextZoomLevel
      return { marks: persisted, request: sendHostUpdatesWithAck(updates).then(() => undefined) }
    },
    recordFeatureInteraction: async (id: FeatureInteractionId) => {
      const current = readLocal()
      const featureInteractions = normalizeFeatureInteractions(current.featureInteractions)
      const existing = featureInteractions[id]
      const optimistic = mergeWebUIState(current, {
        featureInteractions: {
          ...featureInteractions,
          [id]: {
            firstInteractedAt: existing?.firstInteractedAt ?? Date.now(),
            interactionCount: (existing?.interactionCount ?? 0) + 1
          }
        }
      })
      cacheHostState(optimistic)
      try {
        const hostKey = activeHostKey()
        const save = catalog.begin()
        const result = await callRuntimeEnvelope('ui.recordFeatureInteraction', id, 15_000).then(
          hostUiResult
        )
        if (hostKey !== activeHostKey()) {
          return readLocal()
        }
        return await persistHostState(result, save, hostKey)
      } catch {
        return optimistic
      }
    }
  }
}

export function createWebUiApi(): WebUiApi {
  return {
    ...createWebJiraFilterStateApi(),
    ...createWebUiPersistence(),
    readClipboardText: readWebClipboardText,
    readClipboardPasteContent: readWebClipboardPasteContent,
    readSelectionClipboardText: () =>
      Promise.reject(new Error('Selection clipboard is unavailable in the web client')),
    saveClipboardImageAsTempFile: saveWebClipboardImageAsTempFile,
    savePastedTextAsFile: savePastedTextAsWebAgentSessionAttachment,
    clipboardHasImage,
    // Why empty: a browser has no local paste folder, so restored pastes stay to attach again.
    restoreNativeChatPastes: async () => [],
    onAgentSessionUploadRemoved: () => noopUnsubscribe,
    readClipboardImageThumbnail: () => readClipboardImageThumbnail().catch(() => null),
    clipboardWriteRevision: webClipboardWriteRevision,
    writeClipboardText: writeWebClipboardText,
    writeTerminalClipboardText: writeWebClipboardText,
    writeSecretClipboardText: writeWebSecretClipboardText,
    writeSelectionClipboardText: () =>
      Promise.reject(new Error('Selection clipboard is unavailable in the web client')),
    writeClipboardImage: writeWebClipboardImage,
    writeClipboardFile: () => Promise.resolve({ ok: false, reason: 'unsupported-platform' }),
    performNativePaste: () => {
      document.execCommand?.('paste')
    },
    performNativeSelectionAction: performWebSelectionAction,
    onExportPdfRequested: () => noopUnsubscribe,
    onAppMenuPaste: () => noopUnsubscribe,
    onAppMenuSelectionAction: () => noopUnsubscribe,
    onEditableContextPaste: () => noopUnsubscribe,
    isMaximized: () => Promise.resolve(false),
    onOpenSettings: () => noopUnsubscribe,
    onOpenMobilePairing: () => noopUnsubscribe,
    consumePendingOpenMobilePairing: () => Promise.resolve(null),
    // Why: the web client has no native tray/menu bar, so it never queues an open-settings or quit request.
    consumePendingOpenSettings: () => Promise.resolve(false),
    onQuitAndStopAllSessions: () => noopUnsubscribe,
    consumePendingQuitAndStopAllSessions: () => Promise.resolve(false),
    ...WEB_PENDING_LINK_API,
    // Why: the web client has no OS shell handing it files, so there is never a queued open.
    onOpenMarkdownFiles: () => noopUnsubscribe,
    consumePendingMarkdownFileOpens: () => Promise.resolve([]),
    onOpenSetupGuide: () => noopUnsubscribe,
    onOpenFeatureTour: () => noopUnsubscribe,
    onOpenCrashReport: () => noopUnsubscribe,
    // No desktop main process to push state changes; the web client re-reads via ui.get on interaction.
    onStateChanged: () => noopUnsubscribe,
    onToggleLeftSidebar: () => noopUnsubscribe,
    onToggleRightSidebar: () => noopUnsubscribe,
    onToggleWorktreePalette: () => noopUnsubscribe,
    onToggleFloatingTerminal: () => noopUnsubscribe,
    onWindowShortcutConsumed: () => noopUnsubscribe,
    onTerminalShortcutCaptured: () => noopUnsubscribe,
    onToggleQuickOpen: () => noopUnsubscribe,
    onToggleQuickCommandsMenu: () => noopUnsubscribe,
    onOpenTasks: () => noopUnsubscribe,
    onOpenNewWorkspace: () => noopUnsubscribe,
    onOpenWorkspaceBoard: () => noopUnsubscribe,
    onToggleAgentDashboard: () => noopUnsubscribe,
    onJumpToWorktreeIndex: () => noopUnsubscribe,
    onJumpToTabIndex: () => noopUnsubscribe,
    onWorktreeHistoryNavigate: () => noopUnsubscribe,
    onHistorySwipe: () => noopUnsubscribe,
    setHistorySwipeAvailability: () => {},
    onRequestTabCreate: () => noopUnsubscribe,
    replyTabCreate: () => {},
    browserTabRequestsReady: () => {},
    onRequestRemoteCliBrowserScope: () => noopUnsubscribe,
    replyRemoteCliBrowserScope: () => {},
    onRequestTabSetProfile: () => noopUnsubscribe,
    replyTabSetProfile: () => {},
    onRequestTabClose: () => noopUnsubscribe,
    replyTabClose: () => {},
    onBrowserPageTabShortcut: () => noopUnsubscribe,
    onToggleProjectsCollapse: () => noopUnsubscribe,
    onFocusBrowserAddressBar: () => noopUnsubscribe,
    onShowBrowserHistory: () => noopUnsubscribe,
    onFindInBrowserPage: () => noopUnsubscribe,
    onReloadBrowserPage: () => noopUnsubscribe,
    onBrowserHistoryNavigate: () => noopUnsubscribe,
    onBrowserPagePointerDown: () => noopUnsubscribe,
    onZoomBrowserPage: () => noopUnsubscribe,
    onHardReloadBrowserPage: () => noopUnsubscribe,
    onCloseActiveTab: () => noopUnsubscribe,
    onSelectFloatingIndex: () => noopUnsubscribe,
    onSwitchRecentTab: () => noopUnsubscribe,
    onCtrlTabKeyDown: () => noopUnsubscribe,
    onCtrlTabKeyUp: () => noopUnsubscribe,
    onToggleStatusBar: () => noopUnsubscribe,
    onMoveActiveTabToNewWindow: () => noopUnsubscribe,
    onDictationKeyDown: () => noopUnsubscribe,
    onActivateWorktree: () => noopUnsubscribe,
    onCreateTerminal: () => noopUnsubscribe,
    onRequestTerminalCreate: () => noopUnsubscribe,
    onRequestTerminalTabMount: () => noopUnsubscribe,
    replyTerminalCreate: () => {},
    onPublishAgentLaunchTab: () => noopUnsubscribe,
    onAgentLaunchPaneVerdict: () => noopUnsubscribe,
    onStartupDraftNotPasted: () => noopUnsubscribe,
    onLaunchRecipe: () => noopUnsubscribe,
    replyAgentLaunchTabPublish: () => {},
    onRevealTerminalPane: () => noopUnsubscribe,
    replyTerminalPaneReveal: () => {},
    onApplyAgentPaneActivity: () => noopUnsubscribe,
    replyAgentPaneActivity: () => {},
    onSplitTerminal: () => noopUnsubscribe,
    onRenameTerminal: () => noopUnsubscribe,
    onSetPaneTitle: () => noopUnsubscribe,
    onDismissWorkspaceOverlays: () => noopUnsubscribe,
    onFocusTerminal: () => noopUnsubscribe,
    onFocusEditorTab: () => noopUnsubscribe,
    onCloseSessionTab: () => noopUnsubscribe,
    onSessionTabCloseRequest: () => noopUnsubscribe,
    respondSessionTabClose: () => {},
    onMoveSessionTab: () => noopUnsubscribe,
    onOpenFileFromMobile: () => noopUnsubscribe,
    onRevealEditorTabFromRuntime: () => noopUnsubscribe,
    onOpenDiffFromMobile: () => noopUnsubscribe,
    onCloseTerminal: () => noopUnsubscribe,
    onTerminalTabCloseRequest: () => noopUnsubscribe,
    respondTerminalTabClose: () => {},
    onWorkspaceSleep: subscribeWebWorkspaceSleep,
    // Why: paired web is a full renderer that wakes on activation; mobile wake is desktop-host-scoped and never reaches web.
    onResumeSleepingAgents: () => noopUnsubscribe,
    onSleepingMailChanged: () => noopUnsubscribe,
    replySleepingAgentWake: () => {},
    notifySleepingMailAvailability: () => {},
    requestSleepingMailSnapshot: () => {},
    onTerminalZoom: () => noopUnsubscribe,
    ...createWebUiNativeWindowApi()
  }
}
