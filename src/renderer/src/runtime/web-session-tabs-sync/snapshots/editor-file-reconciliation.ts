import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { holdsUnsavedEdit } from '@/store/slices/editor/hydration/moved-project-edits'
import type { MirroredEditorTab, WebSessionTabsSyncState } from '../state'
import type { prepareWebSessionTabsSnapshotBase } from './apply-preparation-base'
import { sameOpenFiles } from './state-equality-files'

/** The open files after this frame: the host's own, minus those it closed, plus everything opened here. */
export function reconcileOpenFiles(
  {
    state,
    snapshot,
    environmentId,
    worktreeId,
    reconcilesNonAgentTabs
  }: ReturnType<typeof prepareWebSessionTabsSnapshotBase>,
  worktreeOpenFiles: readonly OpenFile[],
  mirroredEditorTabs: readonly MirroredEditorTab[],
  mirroredEditorFileIds: ReadonlySet<string>
) {
  const mirroredOpenFiles = [
    ...new Map(mirroredEditorTabs.map((entry) => [entry.file.id, entry.file])).values()
  ]
  const mirroredFileRecords = new Set(mirroredOpenFiles)
  // A host that has not published this worktree yet proves nothing about its editor tabs.
  const reconcilesEditorFiles =
    reconcilesNonAgentTabs && hostSnapshotAffirmsWorktreeContents(snapshot)
  // Only host-mirrored files; locally opened tabs have no host counterpart to list them.
  const unlistedEditorFiles = (reconcilesEditorFiles ? worktreeOpenFiles : []).filter(
    (file) =>
      file.runtimeEnvironmentId === environmentId &&
      (file.mode === 'edit' || file.mode === 'markdown-preview' || file.mode === 'diff') &&
      file.mirroredFromRuntimeSession === true &&
      !mirroredEditorFileIds.has(file.id)
  )
  // The host's close must not drop text typed here: the tab stays as this client's own.
  const releasedEditorFiles = new Set(
    unlistedEditorFiles.filter((file) => holdsUnsavedEdit(file, state.editorDrafts))
  )
  const removedEditorFileIds = new Set(
    unlistedEditorFiles.filter((file) => !releasedEditorFiles.has(file)).map((file) => file.id)
  )
  const isReplacedOpenFile = (file: OpenFile): boolean =>
    mirroredFileRecords.has(file) ||
    (file.runtimeEnvironmentId === environmentId &&
      (removedEditorFileIds.has(file.id) || mirroredEditorFileIds.has(file.id)))
  const replacedOpenFileCount = worktreeOpenFiles.filter(isReplacedOpenFile).length
  // Both consumers are worktree-scoped; use surviving IDs without walking global files.
  const nextWorktreeOpenFileIds = new Set<string>([
    ...worktreeOpenFiles.filter((file) => !isReplacedOpenFile(file)).map((file) => file.id),
    ...mirroredEditorFileIds
  ])
  // No drops, releases or mirrors means identical output; skip the global rebuild equality would discard.
  if (
    replacedOpenFileCount === 0 &&
    mirroredOpenFiles.length === 0 &&
    releasedEditorFiles.size === 0
  ) {
    return { removedEditorFileIds, nextWorktreeOpenFileIds, nextOpenFiles: state.openFiles }
  }
  const retained = state.openFiles
    .filter((file) => !(file.worktreeId === worktreeId && isReplacedOpenFile(file)))
    .map((file) =>
      releasedEditorFiles.has(file) ? { ...file, mirroredFromRuntimeSession: undefined } : file
    )
  const next = [...retained, ...mirroredOpenFiles]
  return {
    removedEditorFileIds,
    nextWorktreeOpenFileIds,
    nextOpenFiles: sameOpenFiles(state.openFiles, next) ? state.openFiles : next
  }
}

/** A host rename keeps its tab id for the new path; unsaved text of the old path moves to its own id. */
export function giveDisplacedUnsavedTabsNewIds(
  state: WebSessionTabsSyncState,
  currentUnifiedTabs: readonly Tab[],
  worktreeOpenFiles: readonly OpenFile[],
  mirroredEditorFileIds: ReadonlySet<string>,
  mirroredEditorHostTabIds: ReadonlySet<string>
): Map<string, string> {
  const newIdByTabId = new Map<string, string>()
  for (const tab of currentUnifiedTabs) {
    if (
      (tab.contentType === 'editor' || tab.contentType === 'diff') &&
      mirroredEditorHostTabIds.has(tab.id) &&
      !mirroredEditorFileIds.has(tab.entityId) &&
      worktreeOpenFiles.some(
        (file) => file.id === tab.entityId && holdsUnsavedEdit(file, state.editorDrafts)
      )
    ) {
      newIdByTabId.set(tab.id, createNonSecureContextUuid())
    }
  }
  return newIdByTabId
}
