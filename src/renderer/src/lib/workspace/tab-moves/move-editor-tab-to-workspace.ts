import { captureEditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { pendingTabsOfFileAnswered } from '@/lib/editor/file-operations/migrate-restored-editor-file-owner'
import { requestEditorSaveQuiesce } from '@/lib/editor/autosave/editor-autosave'
import { editorTabFileAccess } from '@/lib/files/access/local-file-access'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { getWorkspacePath } from '@/lib/workspace/ownership/workspace-path'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { contentRekeyOutcome } from '@/runtime/workspace-layout/intents/layout-owner-content-rekeys'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { RestoredEditorOwnerMigration } from '@/store/slices/editor/types/restored-editor-owner'
import {
  planRestoredEditorMove,
  reparentRestoredEditorThroughLayoutOwner
} from '@/store/slices/editor/tabs/restored-editor-move-through-layout-owner'
import { relativePathInsideRoot } from '#shared/file-access/cross-platform-path'
import type { TabWorkspaceSpot } from '#shared/window-ownership/window-ownership-contracts'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TabMoveFailure } from './move-tab-to-workspace'

type Moved = { tabId: string } | { failed: TabMoveFailure }

/** The target holds this absolute-path tab's file only through a link out, so a relative path would lose its access. */
async function linkLeavesWorkspace(
  state: AppState,
  file: OpenFile,
  workspaceKey: string
): Promise<boolean> {
  const root = getWorkspacePath(state, workspaceKey)
  if (
    !root ||
    file.relativePath !== file.filePath ||
    !relativePathInsideRoot(root, file.filePath) ||
    editorTabFileAccess(state, file)?.kind !== 'user-file'
  ) {
    return false
  }
  try {
    const stat = await statUserOpenedPath(
      { target: { kind: 'local' }, worktreeId: workspaceKey, worktreePath: root },
      file.filePath
    )
    return stat.escapesWorktree
  } catch {
    // Unknown, so the tab keeps the access it has.
    return true
  }
}

function migrationOf(
  state: AppState,
  fileId: string,
  { workspaceKey, hostId }: TabWorkspaceSpot,
  keepAbsolute: boolean
): RestoredEditorOwnerMigration | null {
  const file = state.openFiles.find((entry) => entry.id === fileId)
  const root = getWorkspacePath(state, workspaceKey)
  if (!file || !root) {
    return null
  }
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, workspaceKey) ?? null
  const inside = relativePathInsideRoot(root, file.filePath)
  // A server opens a file outside its workspace only by the grant its terminal gave.
  if (environmentId && !inside) {
    return null
  }
  try {
    return {
      fileId,
      targetWorktreeId: workspaceKey,
      // A path outside the workspace stands for itself.
      targetRelativePath: (!keepAbsolute && inside) || file.filePath,
      targetExecutionHostId: hostId,
      targetRuntimeEnvironmentId: environmentId,
      targetOperationProvenance: captureEditorFileOperationProvenance(
        state,
        workspaceKey,
        environmentId,
        true,
        hostId
      )
    }
  } catch {
    return null
  }
}

/** Every tab of the file goes, with its unsaved text; another window has no copy of that text to take. */
export async function moveEditorTabToWorkspace(
  tab: Tab,
  spot: TabWorkspaceSpot,
  inOtherWindow: boolean
): Promise<Moved> {
  const fileId = tab.entityId
  const { groupId, afterTabId, splitSide, workspaceKey } = spot
  const placement = {
    ...(groupId ? { groupId } : {}),
    ...(afterTabId !== undefined ? { afterTabId } : {}),
    ...(splitSide ? { splitSide } : {})
  }
  const before = useAppStore.getState()
  const source = before.openFiles.find((file) => file.id === fileId)
  if (!source || source.pendingOwnerMigration) {
    return { failed: 'tab_busy' }
  }
  if (
    before.openFiles.some(
      (file) => file.worktreeId === workspaceKey && file.filePath === source.filePath
    )
  ) {
    return { failed: 'already_open' }
  }
  if (inOtherWindow && source.isDirty) {
    return { failed: 'unsaved_elsewhere' }
  }
  // Main holds no record of a Host file, or of its preview that would go along, for the other window to open.
  if (
    inOtherWindow &&
    before.openFiles.some(
      (file) =>
        file.hostBrowse && (file.id === fileId || file.markdownPreviewSourceFileId === fileId)
    )
  ) {
    return { failed: 'other_partition' }
  }
  if (!before.setRestoredEditorOwnerMigrationPending(fileId, true)) {
    return { failed: 'tab_busy' }
  }
  const release = (): void =>
    void useAppStore.getState().setRestoredEditorOwnerMigrationPending(fileId, false)
  let keepAbsolute: boolean
  try {
    await requestEditorSaveQuiesce({ fileId })
    await pendingTabsOfFileAnswered(tab.worktreeId, fileId)
    keepAbsolute = await linkLeavesWorkspace(before, source, workspaceKey)
  } catch {
    release()
    return { failed: 'call_failed' }
  }
  const state = useAppStore.getState()
  // Waiting can bring in typing the editor had not handed over yet.
  if (inOtherWindow && state.openFiles.find((file) => file.id === fileId)?.isDirty) {
    release()
    return { failed: 'unsaved_elsewhere' }
  }
  const args = migrationOf(state, fileId, spot, keepAbsolute)
  if (!args) {
    release()
    return { failed: 'other_partition' }
  }
  if (inOtherWindow) {
    const moved = await handToOtherWindow(state, args, placement)
    release()
    return moved
  }
  const sent = reparentRestoredEditorThroughLayoutOwner(
    useAppStore.setState,
    useAppStore.getState,
    args,
    false,
    release,
    placement
  )
  if (!sent?.ok) {
    release()
    return { failed: 'host_not_owned' }
  }
  return (await contentRekeyOutcome([sent.fileId]))
    ? { tabId: landedTabId(workspaceKey, sent.fileId) }
    : { failed: 'call_failed' }
}

function landedTabId(worktreeId: string, fileId: string): string {
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId]
  return tabs?.find((tab) => tab.entityId === fileId)?.id ?? fileId
}

/** This window draws neither the other workspace nor, once it left, the file: that window opens it from disk. */
function handToOtherWindow(
  state: AppState,
  args: RestoredEditorOwnerMigration,
  placement: Parameters<typeof planRestoredEditorMove>[2]
): Promise<Moved> {
  const plan = planRestoredEditorMove(state, args, placement)
  if (!plan) {
    return Promise.resolve({ failed: 'other_partition' })
  }
  return new Promise((resolve) => {
    const failed = (code: TabMoveFailure): void => resolve({ failed: code })
    const sent = sendLayoutCommandToOwner(plan.from, plan.command, {
      apply: (result) => resolve({ tabId: result.tabId ?? plan.newFileId }),
      asToday: () => failed('host_not_owned'),
      refused: failed
    })
    if (!sent) {
      failed('host_not_owned')
    }
  })
}
