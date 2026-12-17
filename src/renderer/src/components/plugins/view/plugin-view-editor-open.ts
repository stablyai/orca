import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  collectActivePluginCustomEditors,
  useCustomEditorViewStore
} from '@/store/plugins/file-editors/plugin-custom-editors'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { showWorkspaceForFile } from './plugin-view-editor-workspace'
import { captureOpenEditor } from './plugin-view-editor-capture'
import { planEditorShotCleanup, runEditorShotCleanup } from './plugin-view-editor-shot-cleanup'

type Failure = Extract<PluginViewReply, { ok: false }>

const fail = (requestId: string, code: string, message: string): Failure => ({
  requestId,
  ok: false,
  code,
  message
})

export async function openPluginEditor(
  request: Extract<PluginViewRequest, { kind: 'open-editor' }>
): Promise<PluginViewReply> {
  const { requestId, pluginKey, editorId, filePath, capture } = request
  const { reserve, owns } = usePluginViewCaptureStore.getState()
  const isCurrent = (): boolean => !capture || owns(capture.captureId)
  const superseded = (): Failure =>
    fail(requestId, 'capture_superseded', 'This editor shot has ended.')
  if (capture) {
    reserve(capture.captureId)
  }
  await usePluginPanelsStore.getState().fetchPlugins()
  if (!isCurrent()) {
    return superseded()
  }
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
    appStoreActions.closeSettingsPage()
  }
  const previousWorktreeId = useAppStore.getState().activeWorktreeId
  const paths = [filePath, ...(request.filePathAliases ?? [])]
  const workspace = await showWorkspaceForFile(paths, request.fallbackFolder, isCurrent)
  if (!isCurrent() || (workspace && 'cancelled' in workspace)) {
    if (capture?.scratch && workspace?.addedRepoId) {
      planEditorShotCleanup(capture.captureId, {
        fileId: null,
        openedByShot: false,
        scratchRepoId: workspace.addedRepoId,
        previousWorktreeId: null
      })
      await runEditorShotCleanup(capture.captureId)
    }
    return superseded()
  }
  if (!workspace) {
    return fail(
      requestId,
      PLUGIN_VIEW_NO_WORKSPACE_CODE,
      'No workspace shows the file, and Orca could not open its folder as a folder workspace.'
    )
  }
  if (capture) {
    planEditorShotCleanup(capture.captureId, {
      fileId: null,
      openedByShot: false,
      scratchRepoId: capture.scratch ? (workspace.addedRepoId ?? null) : null,
      previousWorktreeId
    })
  }
  const openBefore = new Set(useAppStore.getState().openFiles.map((file) => file.id))
  const fileId = await appStoreActions.openFile(
    {
      filePath: workspace.filePath,
      relativePath: workspace.relativePath,
      worktreeId: workspace.worktreeId,
      language: detectLanguage(workspace.filePath),
      mode: 'edit'
    },
    { preview: false }
  )
  if (capture) {
    planEditorShotCleanup(capture.captureId, {
      fileId: fileId ?? null,
      openedByShot: Boolean(isCurrent() && fileId && !openBefore.has(fileId) && !capture.keepOpen),
      scratchRepoId: capture.scratch ? (workspace.addedRepoId ?? null) : null,
      previousWorktreeId: isCurrent() ? previousWorktreeId : null
    })
    if (!isCurrent()) {
      await runEditorShotCleanup(capture.captureId)
      return superseded()
    }
  }
  if (!fileId) {
    return fail(requestId, 'editor_unavailable', 'The editor did not open.')
  }
  useCustomEditorViewStore.getState().setChoice(fileId, editor.key)
  if (!capture) {
    return { requestId, ok: true }
  }
  return captureOpenEditor(requestId, fileId, capture)
}
