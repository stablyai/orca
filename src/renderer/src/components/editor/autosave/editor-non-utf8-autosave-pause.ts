import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import type { resolveEditorModelOwner } from '../model-lifetime/identity/editor-model-owner'
import { editorPhysicalFileKey } from '../model-lifetime/identity/editor-physical-file-key'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

export type PausedFile = Parameters<typeof resolveEditorModelOwner>[0] &
  Pick<OpenFile, 'id' | 'filePath'>

// Why: autosave must not convert a non-UTF-8 file unasked; a confirmed explicit save lifts the pause.
const pausedFiles = new Set<string>()

// Why: share the autosave hold's host-aware identity; an unknown host keeps the pause on its own tab.
function pauseKey(file: PausedFile, state: WorktreeOperationRouteState): string {
  return editorPhysicalFileKey(state, file, file.filePath) ?? file.id
}

export function isAutosavePausedForNonUtf8File(
  file: PausedFile,
  state: WorktreeOperationRouteState
): boolean {
  return pausedFiles.size > 0 && pausedFiles.has(pauseKey(file, state))
}

/** Tells the user once per pause, so a refused autosave never repeats as a loop of notices. */
export function pauseAutosaveForNonUtf8File(
  file: PausedFile,
  state: WorktreeOperationRouteState
): void {
  const key = pauseKey(file, state)
  if (pausedFiles.has(key)) {
    return
  }
  pausedFiles.add(key)
  toast.warning(
    translate(
      'auto.components.editor.editor.save.notUtf8.notice',
      "Autosave is paused for {{name}} because it isn't UTF-8 text. Saving it yourself rewrites it as UTF-8 and replaces any characters that aren't valid UTF-8.",
      { name: basename(file.filePath) }
    )
  )
}

export function resumeAutosaveForNonUtf8File(
  file: PausedFile,
  state: WorktreeOperationRouteState
): void {
  pausedFiles.delete(pauseKey(file, state))
}

/** Close, reload or discard ends paused edits; later edits must ask the host again. */
export function releaseNonUtf8PausesWithoutDirtyTab(
  openFiles: readonly (PausedFile & Pick<OpenFile, 'isDirty'>)[],
  state: WorktreeOperationRouteState
): void {
  if (pausedFiles.size === 0) {
    return
  }
  const dirty = new Set(
    openFiles.filter((file) => file.isDirty).map((file) => pauseKey(file, state))
  )
  for (const key of pausedFiles) {
    if (!dirty.has(key)) {
      pausedFiles.delete(key)
    }
  }
}

export function __clearNonUtf8AutosavePausesForTests(): void {
  pausedFiles.clear()
}
