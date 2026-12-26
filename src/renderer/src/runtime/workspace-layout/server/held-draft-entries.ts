import {
  withStrandedEditorDrafts,
  type StrandedEditorDrafts
} from '@/lib/workspace/persistence/stranded-editor-drafts'
import { isEditDroppedOnClose } from '@/store/slices/editor/closing/edits-dropped-on-close'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import {
  pureClientDraftTabKey,
  type PureClientDraft
} from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'

export type DraftState = Pick<AppState, 'openFiles' | 'editorDrafts' | 'strandedEditorDrafts'>

/** The text this tab would save to its file, as main is told; a diff or read-only tab saves none. */
export function unsavedTextOfTab(
  { editorDrafts }: Pick<AppState, 'editorDrafts'>,
  file: OpenFile
): string | undefined {
  return isEditableFileTab(file) && file.isDirty && !isEditDroppedOnClose(file.id)
    ? editorDrafts[file.id]
    : undefined
}

const isEditableFileTab = (file: OpenFile): boolean =>
  file.mode === 'edit' && file.readOnly !== true

/** The server's unsaved texts this window holds, one entry per file; stranded ones travel on it. */
export function heldDraftEntries(
  state: DraftState,
  environmentId: string
): { drafts: Map<string, PureClientDraft>; cleanKeys: string[]; tabKeys: Set<string> } {
  const live: Record<string, PersistedOpenFile[]> = {}
  const cleanKeys: string[] = []
  for (const file of state.openFiles) {
    if (file.runtimeEnvironmentId !== environmentId || !isEditableFileTab(file)) {
      continue
    }
    const draft = unsavedTextOfTab(state, file)
    if (draft === undefined) {
      cleanKeys.push(pureClientDraftTabKey(file.worktreeId, file.filePath))
      continue
    }
    ;(live[file.worktreeId] ??= []).push({
      filePath: file.filePath,
      relativePath: file.relativePath,
      worktreeId: file.worktreeId,
      language: file.language,
      ...(file.isPreview ? { isPreview: true } : {}),
      ...(file.fromProjectMove ? { fromProjectMove: true } : {}),
      runtimeEnvironmentId: environmentId,
      dirtyDraftContent: draft,
      ...(file.lastKnownDiskSignature
        ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
        : {})
    })
  }
  const tabKeys = new Set(
    Object.values(live).flatMap((files) =>
      files.map((file) => pureClientDraftTabKey(file.worktreeId, file.filePath))
    )
  )
  const stranded: StrandedEditorDrafts = {}
  for (const [ownerKey, files] of Object.entries(state.strandedEditorDrafts)) {
    const own = files.filter((file) => file.runtimeEnvironmentId === environmentId)
    if (own.length > 0) {
      stranded[ownerKey] = own
    }
  }
  const drafts = new Map<string, PureClientDraft>()
  for (const [worktreeId, files] of Object.entries(withStrandedEditorDrafts(live, stranded))) {
    for (const file of files) {
      const key = pureClientDraftTabKey(worktreeId, file.filePath)
      drafts.set(key, { ...file, worktreeId, ...(tabKeys.has(key) ? {} : { waiting: true }) })
    }
  }
  return { drafts, cleanKeys, tabKeys }
}
