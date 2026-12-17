import { pluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'
import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  PLUGIN_VIEW_NOT_SHOWN_CODE,
  type PluginViewCapture,
  type PluginViewReply,
  type PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { useAppStore } from '@/store/index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import {
  measurePluginPanelGuest,
  measurePluginPanelSurface,
  nextPaintedFrames,
  waitForColorScheme,
  panelSurface,
  waitForPluginPanelDraw
} from './plugin-view-panel-settle'
import { finishPluginSurface, trackPluginSurface } from './plugin-view-surface'
import { restoreActedPanel, settleAndActOnPanel } from './plugin-view-capture-acts'
import { pluginPanelNotShownReason } from './plugin-view-shown'
import { endPluginShotReplay, replayPluginPanel } from './plugin-view-replay'
import { openPluginEditor } from './plugin-view-editor-open'
import { runEditorShotCleanup } from './plugin-view-editor-shot-cleanup'
import { captureChrome } from './plugin-view-chrome-capture'
import { pickWorkspaceToShow } from './plugin-view-workspace-pick'
import {
  openFolderWorkspace,
  openWorkspaceFile,
  runBuiltInAction
} from './plugin-view-host-actions'

type Failure = Extract<PluginViewReply, { ok: false }>

const fail = (requestId: string, code: string, message: string): Failure => ({
  requestId,
  ok: false,
  code,
  message
})

const NO_WORKSPACE_MESSAGE =
  'Orca shows plugin panels and editors beside an open workspace, and none is showing or could be selected.'

/** `open` may leave Settings for the workspace behind it; a capture never changes the view. */
function showWorkspace(requestId: string, leaveSettings: boolean): Failure | null {
  const state = useAppStore.getState()
  if (leaveSettings && state.activeView === 'settings') {
    state.closeSettingsPage()
  }
  const shown = useAppStore.getState()
  const pick =
    canShowRightSidebarForView(shown.activeView) && !shown.activeWorktreeId
      ? pickWorkspaceToShow(selectWorktreesByRepo(shown), selectFolderWorkspaces(shown))
      : null
  if (pick) {
    // Renderer state only: the hidden window stays hidden, and no terminal is started.
    activateAndRevealWorkspace(pick, {
      providesInitialSurface: true,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  }
  const next = useAppStore.getState()
  if (!canShowRightSidebarForView(next.activeView) || !next.activeWorktreeId) {
    return fail(requestId, PLUGIN_VIEW_NO_WORKSPACE_CODE, NO_WORKSPACE_MESSAGE)
  }
  return null
}

async function openPanel(
  request: Extract<PluginViewRequest, { kind: 'open-panel' }>
): Promise<PluginViewReply> {
  const { requestId, pluginKey, panelId, capture } = request
  const owner = capture?.captureId ?? requestId
  const { reserve, owns } = usePluginViewCaptureStore.getState()
  if (capture) {
    reserve(owner)
  }
  // Why fetch first: a folder `dev load` just added is not in this window's list yet.
  await usePluginPanelsStore.getState().fetchPlugins()
  if (capture && !owns(owner)) {
    return fail(requestId, 'capture_superseded', 'This panel shot has ended.')
  }
  const tabKey = pluginPanelTabKey(pluginKey, panelId)
  const known = usePluginPanelsStore
    .getState()
    .plugins.some(
      (plugin) =>
        plugin.pluginKey === pluginKey && plugin.panels.some((panel) => panel.tabKey === tabKey)
    )
  if (!known) {
    return fail(requestId, 'panel_unavailable', `This window does not list ${tabKey} yet.`)
  }
  if (capture?.ifShown) {
    // Never open or switch: the person may have moved on to another tab.
    const away = pluginPanelNotShownReason(useAppStore.getState(), tabKey)
    return away
      ? fail(requestId, PLUGIN_VIEW_NOT_SHOWN_CODE, away)
      : capturePanel(requestId, tabKey, capture)
  }
  const blocked = showWorkspace(requestId, capture === undefined)
  if (blocked) {
    return blocked
  }
  const state = useAppStore.getState()
  state.setRightSidebarTab(tabKey)
  state.setRightSidebarOpen(true)
  if (!capture) {
    return { requestId, ok: true }
  }
  return capturePanel(requestId, tabKey, capture)
}

async function capturePanel(
  requestId: string,
  tabKey: string,
  capture: PluginViewCapture
): Promise<PluginViewReply> {
  const wantDark = capture.colorScheme === undefined ? null : capture.colorScheme === 'dark'
  const owner = capture.captureId ?? requestId
  usePluginViewCaptureStore
    .getState()
    .begin({ panelWidth: capture.width ?? null, dark: wantDark, owner })
  const status = await waitForPluginPanelDraw(tabKey, capture.guestRevision, capture.timeoutMs)
  if (status.value?.failure) {
    return fail(requestId, 'panel_failed', `The plugin panel ${status.value.failure}.`)
  }
  await waitForColorScheme(wantDark)
  const { owns } = usePluginViewCaptureStore.getState()
  const isCurrent = (): boolean => owns(owner)
  const prepared = await settleAndActOnPanel(tabKey, status.value?.ui, capture.acts, {
    owner: capture.captureId,
    isCurrent
  })
  if (!prepared.ok) {
    return fail(requestId, 'act_unsupported', 'Only a drawn components panel takes --act.')
  }
  let rect = measurePluginPanelSurface(tabKey)
  // The panel sits inside the sidebar's border; one correction makes it exactly --width wide.
  if (rect && capture.width !== undefined && Math.round(rect.width) !== capture.width) {
    usePluginViewCaptureStore
      .getState()
      .setPanelWidth(capture.width + (capture.width - Math.round(rect.width)), owner)
    // A resize relayouts the panel; let it paint before main captures.
    await nextPaintedFrames()
    await nextPaintedFrames()
    rect = measurePluginPanelSurface(tabKey)
  }
  if (!isCurrent()) {
    return fail(requestId, 'capture_superseded', 'Another capture replaced this panel shot.')
  }
  if (!rect) {
    return fail(requestId, 'panel_hidden', 'The plugin panel is not on screen.')
  }
  trackPluginSurface(owner, () => panelSurface(tabKey), rect)
  const dark = document.documentElement.classList.contains('dark')
  const guestRect = status.value?.ui === 'html' ? measurePluginPanelGuest(tabKey) : null
  return {
    requestId,
    ok: true,
    panel: {
      rect,
      ui: status.value?.ui ?? 'components',
      guestUrl: status.value?.guestUrl ?? null,
      ...(guestRect ? { guestRect } : {}),
      issue: status.value?.issue ?? null,
      colorScheme: dark ? 'dark' : 'light',
      themeApplied: wantDark !== null && dark === wantDark,
      settled: status.settled,
      ...(prepared.pendingRequests === undefined
        ? {}
        : { pendingRequests: prepared.pendingRequests }),
      ...(prepared.actions ? { actions: prepared.actions } : {})
    }
  }
}

export async function handlePluginViewRequest(
  request: PluginViewRequest
): Promise<PluginViewReply> {
  try {
    switch (request.kind) {
      case 'open-panel':
        return await openPanel(request)
      case 'open-editor':
        return await openPluginEditor(request)
      case 'replay-panel':
        return await replayPluginPanel(request)
      case 'capture-chrome':
        return await captureChrome(request)
      case 'open-file':
        return openWorkspaceFile(request)
      case 'run-action':
        return runBuiltInAction(request)
      case 'open-folder-workspace':
        return openFolderWorkspace(request)
      case 'verify-editor-copy':
        return {
          requestId: request.requestId,
          ok: true,
          surfaceVerified: finishPluginSurface(request.captureId)
        }
      case 'end-capture': {
        const surfaceVerified = finishPluginSurface(request.captureId)
        endPluginShotReplay()
        usePluginViewCaptureStore.getState().end(request.captureId)
        const [, restored] = await Promise.all([
          runEditorShotCleanup(request.captureId),
          restoreActedPanel(request.captureId)
        ])
        return {
          requestId: request.requestId,
          ok: true,
          ...(surfaceVerified ? { surfaceVerified } : {}),
          ...(restored === undefined ? {} : { restored })
        }
      }
    }
  } catch (error) {
    return fail(
      request.requestId,
      'renderer_error',
      error instanceof Error ? error.message : String(error)
    )
  }
}
