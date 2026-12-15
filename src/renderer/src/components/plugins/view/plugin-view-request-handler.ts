import { pluginPanelTabKey } from '../../../../../shared/plugins/frames/plugin-tab-key'
import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  PLUGIN_VIEW_NOT_SHOWN_CODE,
  type PluginViewReply,
  type PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { canShowRightSidebarForView } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  collectActivePluginCustomEditors,
  useCustomEditorViewStore
} from '@/store/plugins/file-editors/plugin-custom-editors'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { restoreActedPanel } from './plugin-view-capture-acts'
import { capturePanel } from './plugin-view-panel-capture'
import {
  PLUGIN_PANEL_SHOW_WAIT_MS,
  PLUGIN_PANEL_SHOWN_KEYS,
  pluginPanelNotShownReason,
  waitForPluginPanelShown
} from './plugin-view-shown'
import { endPluginShotReplay, replayPluginPanel } from './plugin-view-replay'
import { showWorkspaceForFile } from './plugin-view-editor-workspace'
import { captureOpenEditor } from './plugin-view-editor-capture'
import { planEditorShotCleanup, runEditorShotCleanup } from './plugin-view-editor-shot-cleanup'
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

export { PLUGIN_PANEL_SHOW_WAIT_MS }

const NO_WORKSPACE_MESSAGE =
  'Orca shows plugin panels and editors beside an open workspace, and none is showing or could be selected.'
const NO_EDITOR_WORKSPACE_MESSAGE =
  'No workspace shows the file, and Orca could not open its folder as a folder workspace.'
const PANEL_NOT_SHOWN_MESSAGE = 'This page does not show plugin panels.'

type PendingOpenRollback = {
  tab: AppState['rightSidebarTab']
  open: boolean
  expectedTab: AppState['rightSidebarTab']
  expectedRouteRequestId: number | null
}

let openPanelGeneration = 0
let pendingOpenRollback: PendingOpenRollback | null = null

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
  request: Extract<PluginViewRequest, { kind: 'open-panel' }>,
  signal?: AbortSignal
): Promise<PluginViewReply> {
  const { requestId, pluginKey, panelId, capture } = request
  // Why fetch first: a folder `dev load` just added is not in this window's list yet.
  await usePluginPanelsStore.getState().fetchPlugins()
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
  if (signal?.aborted) {
    return fail(requestId, PLUGIN_VIEW_NOT_SHOWN_CODE, PANEL_NOT_SHOWN_MESSAGE)
  }
  const before = useAppStore.getState()
  const initialWorktreeId = before.activeWorktreeId
  if (!initialWorktreeId) {
    return fail(requestId, PLUGIN_VIEW_NO_WORKSPACE_CODE, NO_WORKSPACE_MESSAGE)
  }
  const generation = ++openPanelGeneration
  const previousRollback = pendingOpenRollback
  const inheritsPreviousRoute =
    previousRollback !== null &&
    before.rightSidebarTab === previousRollback.expectedTab &&
    before.rightSidebarRouteRequestId === previousRollback.expectedRouteRequestId
  const rollbackTab = inheritsPreviousRoute ? previousRollback.tab : before.rightSidebarTab
  const rollbackOpen =
    inheritsPreviousRoute && before.rightSidebarOpen
      ? previousRollback.open
      : before.rightSidebarOpen
  pendingOpenRollback = {
    tab: rollbackTab,
    open: rollbackOpen,
    expectedTab: before.rightSidebarTab,
    expectedRouteRequestId: before.rightSidebarRouteRequestId
  }
  let shown = false
  let writtenRouteRequestId: number | null = null
  try {
    before.setRightSidebarTab(tabKey)
    writtenRouteRequestId = useAppStore.getState().rightSidebarRouteRequestId
    pendingOpenRollback.expectedTab = tabKey
    pendingOpenRollback.expectedRouteRequestId = writtenRouteRequestId
    before.setRightSidebarOpen(true)
    shown = await waitForPluginPanelShown({
      store: {
        getState: useAppStore.getState,
        subscribe: (listener) =>
          subscribeAppStoreKeys(PLUGIN_PANEL_SHOWN_KEYS, () => listener(useAppStore.getState()))
      },
      tabKey,
      initialWorktreeId,
      isSuperseded: () => generation !== openPanelGeneration,
      signal
    })
  } finally {
    if (generation === openPanelGeneration) {
      const rollback = pendingOpenRollback
      pendingOpenRollback = null
      const current = useAppStore.getState()
      // Why: skip rollback if the user switched tabs during the wait so their choice is preserved.
      if (
        !shown &&
        rollback !== null &&
        current.rightSidebarTab === tabKey &&
        current.rightSidebarRouteRequestId === writtenRouteRequestId
      ) {
        useAppStore.setState({
          rightSidebarTab: rollback.tab,
          ...(current.rightSidebarOpen ? { rightSidebarOpen: rollback.open } : {})
        })
      }
    }
  }
  if (!shown) {
    return fail(requestId, PLUGIN_VIEW_NOT_SHOWN_CODE, PANEL_NOT_SHOWN_MESSAGE)
  }
  if (!capture) {
    return { requestId, ok: true }
  }
  return capturePanel(requestId, tabKey, capture)
}

async function openEditor(
  request: Extract<PluginViewRequest, { kind: 'open-editor' }>
): Promise<PluginViewReply> {
  const { requestId, pluginKey, editorId, filePath, capture } = request
  await usePluginPanelsStore.getState().fetchPlugins()
  const editor = collectActivePluginCustomEditors(usePluginPanelsStore.getState().plugins).find(
    (entry) => entry.pluginKey === pluginKey && entry.id === editorId
  )
  if (!editor) {
    return fail(
      requestId,
      'editor_unavailable',
      `This window does not list ${pluginKey}/${editorId} yet.`
    )
  }
  if (useAppStore.getState().activeView === 'settings') {
    useAppStore.getState().closeSettingsPage()
  }
  const previousWorktreeId = useAppStore.getState().activeWorktreeId
  const paths = [filePath, ...(request.filePathAliases ?? [])]
  const workspace = await showWorkspaceForFile(paths, request.fallbackFolder)
  if (!workspace) {
    return fail(requestId, PLUGIN_VIEW_NO_WORKSPACE_CODE, NO_EDITOR_WORKSPACE_MESSAGE)
  }
  const openBefore = new Set(useAppStore.getState().openFiles.map((file) => file.id))
  const fileId = await useAppStore.getState().openFile(
    {
      filePath: workspace.filePath,
      relativePath: workspace.relativePath,
      worktreeId: workspace.worktreeId,
      language: detectLanguage(workspace.filePath),
      mode: 'edit'
    },
    { preview: false }
  )
  if (!fileId) {
    return fail(requestId, 'editor_unavailable', 'The editor did not open.')
  }
  useCustomEditorViewStore.getState().setChoice(fileId, editor.key)
  if (!capture) {
    return { requestId, ok: true }
  }
  planEditorShotCleanup(capture.captureId, {
    fileId,
    openedByShot: !openBefore.has(fileId) && !capture.keepOpen,
    scratchRepoId: capture.scratch ? (workspace.addedRepoId ?? null) : null,
    previousWorktreeId
  })
  return captureOpenEditor(requestId, fileId, capture)
}

export async function handlePluginViewRequest(
  request: PluginViewRequest,
  options?: { signal?: AbortSignal }
): Promise<PluginViewReply> {
  try {
    switch (request.kind) {
      case 'open-panel':
        return await openPanel(request, options?.signal)
      case 'open-editor':
        return await openEditor(request)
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
      case 'end-capture': {
        endPluginShotReplay()
        usePluginViewCaptureStore.getState().end(request.captureId)
        await runEditorShotCleanup(request.captureId)
        const restored = await restoreActedPanel()
        return {
          requestId: request.requestId,
          ok: true,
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
