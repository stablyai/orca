// Propose per-workspace rename IDs to main; its frame atomically rekeys drafts/buffers/autosave gate. Refusal changes nothing.

import {
  isTwinWorkspace,
  runtimeEnvironmentIdUnlessTwin
} from '@/lib/workspace/ownership/resolve-owner'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  isWorkspaceOwnedByThisWindow,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { isShownInAnotherWindow } from '@/runtime/workspace-layout/frames/layout-frame-source-holds'
import { isRemoteClientLayoutWorkspace } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import {
  expectContentRekey,
  framesShowTabRekeys,
  type TabRekey
} from '@/runtime/workspace-layout/intents/layout-owner-content-rekeys'
import type { EditorFileRename } from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'
import type { OpenFile } from '../types/open-file'
import type {
  EditorFilePlacement,
  OpenFilePathRekey,
  RekeyOpenFilesResult
} from '../types/open-file-path-rekey'
import { isEditorTabContentType } from './editor-tab-content-type'
import { restorableEditorFile } from './editor-tab-layout-owner'
import { layoutEditorViewOfOpenFile } from './open-file-layout-view'
import { editorFileWorkspaces } from './workspace-editor-files'
import { rekeyVideoTabNotes } from '@/components/editor/document-media/video-tab-notes'
import { rekeyEditorBytesDocuments } from '@/components/editor/save/bytes/editor-bytes-document-boxes'
import { handOffRenamedEditorModels } from '@/lib/editor/monaco/editor-model-rename-handoff'
import { handOffRenamedNotebookKernels } from '@/lib/editor/notebook/ipynb-kernel-rename'
import { editorNavigationHistory } from '@/lib/editor/navigation/navigation-history'

/** Main's renames in `workspaceId`: an owned edit-mode file's record moves from its old path; a view takes the new one. */
function renamesOf(
  workspaceId: string,
  rekeys: readonly OpenFilePathRekey[],
  before: ReadonlyMap<string, OpenFile>,
  after: ReadonlyMap<string, OpenFile>
): EditorFileRename[] {
  return rekeys.map(({ oldFileId, newFileId }) => {
    const old = before.get(oldFileId)
    const renamed = after.get(newFileId)
    const view = renamed && layoutEditorViewOfOpenFile(renamed, workspaceId)
    return {
      fileId: oldFileId,
      newFileId,
      ...(old?.mode === 'edit' && renamed?.worktreeId === workspaceId
        ? { record: { fromFilePath: old.filePath, file: restorableEditorFile(renamed) } }
        : {}),
      ...(view ? { view } : {})
    }
  })
}

/** The workspace's editor tabs under their ids after the rename, as main renames them. */
function tabRekeysOf(
  state: AppState,
  worktreeId: string,
  rekeys: readonly OpenFilePathRekey[]
): TabRekey[] {
  const ids = new Map(rekeys.map((rekey) => [rekey.oldFileId, rekey.newFileId]))
  return (state.unifiedTabsByWorktree[worktreeId] ?? []).flatMap((tab) => {
    const newEntityId = ids.get(tab.entityId)
    return isEditorTabContentType(tab.contentType) && newEntityId !== undefined
      ? [
          {
            tabId: tab.id,
            entityId: tab.entityId,
            newTabId: ids.get(tab.id) ?? tab.id,
            newEntityId
          }
        ]
      : []
  })
}

/** Preflight current store, then atomically rename all main-owned workspaces with one durable write per partition. Send twins alone to isolate paired host_not_owned refusal; paired workspaces use direct window rekey. */
export function renameEditorFilesThroughLayoutOwner(
  set: AppStoreSet,
  get: AppStoreGet,
  rekeys: readonly OpenFilePathRekey[],
  moveOperationId: string | undefined,
  /** The window's pure rekey (rekey-open-files-action), passed in so neither module imports the other. */
  rekeyOpenFilesPatch: (
    state: AppState,
    rekeys: readonly OpenFilePathRekey[],
    moveOperationId: string | undefined
  ) => { ok: true; patch: Partial<AppState> } | Extract<RekeyOpenFilesResult, { ok: false }>,
  renamedInOtherWindows?: readonly EditorFilePlacement[]
): RekeyOpenFilesResult {
  const state = get()
  const planned = rekeyOpenFilesPatch(state, rekeys, moveOperationId)
  if (!planned.ok) {
    return planned
  }
  const before = new Map(state.openFiles.map((file) => [file.id, file]))
  const after = new Map((planned.patch.openFiles ?? []).map((file) => [file.id, file]))
  const rekeyHere = (own: readonly OpenFilePathRekey[]) => (s: AppState) => {
    const next = rekeyOpenFilesPatch(s, own, moveOperationId)
    if (!next.ok) {
      return {}
    }
    // Why here: this runs as the rename lands, so the old tab's close never frees its bytes.
    rekeyEditorBytesDocuments(own)
    rekeyVideoTabNotes(own)
    handOffRenamedEditorModels(s, own)
    handOffRenamedNotebookKernels(s, own)
    editorNavigationHistory.rekeyOpenFiles(before, own)
    return next.patch
  }
  const byWorktree = new Map<string, OpenFilePathRekey[]>()
  const elsewhere: OpenFilePathRekey[] = []
  for (const rekey of rekeys) {
    const ownerId = before.get(rekey.oldFileId)?.worktreeId
    if (ownerId === undefined) {
      continue
    }
    for (const worktreeId of editorFileWorkspaces(
      state.unifiedTabsByWorktree,
      rekey.oldFileId,
      ownerId
    )) {
      const isRenamedElsewhere =
        !renamedInOtherWindows ||
        !hasShareOfWorkspace(state, worktreeId) ||
        renamedInOtherWindows.some(
          (placement) => placement.worktreeId === worktreeId && placement.fileId === rekey.oldFileId
        )
      if (isRenamedElsewhere && isTabInAnotherWindow(state, worktreeId, rekey.oldFileId)) {
        elsewhere.push(rekey)
        continue
      }
      byWorktree.set(worktreeId, [...(byWorktree.get(worktreeId) ?? []), rekey])
    }
  }
  if (elsewhere.length > 0) {
    set(rekeyHere(elsewhere)(get()))
  }
  const mains: RenamePart[] = []
  const remoteByEnv = new Map<string, RenamePart[]>()
  const send = (parts: readonly RenamePart[]) =>
    sendRenames(set, get, state, parts, rekeyHere, (worktreeId, own) =>
      renamesOf(worktreeId, own, before, after)
    )
  for (const [worktreeId, own] of byWorktree) {
    const envId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
    if (envId) {
      if (isRemoteClientLayoutWorkspace(envId, worktreeId)) {
        remoteByEnv.set(envId, [...(remoteByEnv.get(envId) ?? []), { worktreeId, own }])
      } else {
        set(rekeyHere(own)(get()))
      }
    } else if (isTwinWorkspace(state, worktreeId)) {
      // Why alone: main's host_not_owned for a twin would refuse every workspace sent with it.
      send([{ worktreeId, own }])
    } else {
      mains.push({ worktreeId, own })
    }
  }
  for (const parts of remoteByEnv.values()) {
    send(parts)
  }
  if (mains.length > 0) {
    send(mains)
  }
  return { ok: true }
}

/** The host the ownership snapshot names the workspace under; a direct SSH one has no environment. */
function windowHostId(state: AppState, worktreeId: string): ExecutionHostId | null {
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  return (
    getResolvedExecutionHostIdForWorktree(state, worktreeId) ??
    (environmentId ? toRuntimeExecutionHostId(environmentId) : null)
  )
}

/** Only the window that draws a file's tab may rename it: no other one holds its unsaved text. */
function isTabInAnotherWindow(state: AppState, worktreeId: string, fileId: string): boolean {
  return (
    isShownInAnotherWindow(worktreeId, windowHostId(state, worktreeId)) &&
    !state.unifiedTabsByWorktree[worktreeId]?.some(
      (tab) => tab.entityId === fileId && isEditorTabContentType(tab.contentType)
    )
  )
}

/** Main refuses a rename from a window that draws no part of the workspace. */
function hasShareOfWorkspace(state: AppState, worktreeId: string): boolean {
  const hostId = windowHostId(state, worktreeId)
  const split =
    getWindowOwnershipSnapshot().splitByWorkspace?.[
      workspaceIdentityForRenderer(worktreeId, hostId)
    ]
  return (
    isWorkspaceOwnedByThisWindow(worktreeId, hostId) ||
    Boolean(split?.some(({ windowKey }) => windowKey === currentWindowKey()))
  )
}

/** The placements this window renames itself when it follows another window's rename. */
export function placementsRenamedHere(
  state: AppState,
  files: readonly OpenFile[]
): EditorFilePlacement[] {
  return files.flatMap(({ id, worktreeId: ownerId }) =>
    [...editorFileWorkspaces(state.unifiedTabsByWorktree, id, ownerId)]
      .filter((worktreeId) => !isTabInAnotherWindow(state, worktreeId, id))
      .map((worktreeId) => ({ worktreeId, fileId: id }))
  )
}

type RenamePart = { worktreeId: string; own: OpenFilePathRekey[] }

/** One rename command over `parts`, its content rekey applied by the frame that shows it. */
function sendRenames(
  set: AppStoreSet,
  get: AppStoreGet,
  state: AppState,
  [first, ...rest]: readonly RenamePart[],
  rekeyHere: (own: readonly OpenFilePathRekey[]) => (s: AppState) => Partial<AppState>,
  renamesIn: (worktreeId: string, own: readonly OpenFilePathRekey[]) => EditorFileRename[]
): void {
  if (!first) {
    return
  }
  const parts = [first, ...rest]
  // A file placed in several of these workspaces rekeys its content once.
  const partRekeys = [...new Set(parts.flatMap((part) => part.own))]
  const shown = parts
    .map((part) => ({
      worktreeId: part.worktreeId,
      tabs: tabRekeysOf(state, part.worktreeId, part.own)
    }))
    .filter((part) => part.tabs.length > 0)
  const expected = expectContentRekey(
    // A change no tab shows changes no frame: main's answer rekeys it.
    {
      shows: (cache) =>
        shown.length > 0 &&
        shown.every((part) =>
          framesShowTabRekeys(cache, part.worktreeId, part.worktreeId, part.tabs)
        ),
      patch: rekeyHere(partRekeys)
    },
    partRekeys.flatMap((rekey) => [rekey.oldFileId, rekey.newFileId])
  )
  // Today's rekey is the window's own: it settles as applied, so the disk move stands.
  const today = (): void => expected.applied((patch) => set(patch), get())
  const sent = sendLayoutApply(
    state,
    first.worktreeId,
    {
      type: 'renameEditorFiles',
      renames: renamesIn(first.worktreeId, first.own),
      ...(rest.length > 0
        ? {
            alsoIn: rest.map((part) => ({
              workspace: part.worktreeId,
              renames: renamesIn(part.worktreeId, part.own)
            }))
          }
        : {})
    },
    {
      apply: () => expected.applied((patch) => set(patch), get()),
      asToday: today,
      refused: () => expected.dropped()
    }
  )
  if (!sent) {
    today()
  }
}
