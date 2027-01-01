import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { deleteUntouchedUntitledFile } from '@/store/slices/editor/tabs/untitled-file-cleanup'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance
} from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { awaitsServerFrames } from '@/runtime/workspace-layout/server/awaited-server-frames'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { translate } from '@/i18n/i18n'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { isSameUnsavedText } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { reopenFromNotice } from './reopen-from-notice'
import {
  recordSelfWrite,
  SELF_WRITE_REMOTE_TTL_MS
} from '@/lib/editor/external-changes/editor-self-write-registry'

export function closedUnsavedFilesToastTitle(count: number, workspace: string): string {
  return translate(
    'components.workspace.delete.unsavedEdits.closedToast',
    'Closed {{count}} files with unsaved edits from {{workspace}}',
    {
      count,
      workspace,
      defaultValue_one: 'Closed {{count}} file with unsaved edits from {{workspace}}'
    }
  )
}

/** Recovery creates new files only in the file's named workspace or the active one, never at the removed paths; `asDirtyDrafts` keeps the text unsaved in an empty untitled file. */
export async function reopenClosedUnsavedFiles(
  closed: readonly ClosedUnsavedFile[],
  {
    asDirtyDrafts = false,
    onOpened
  }: {
    asDirtyDrafts?: boolean
    onOpened?: (file: ClosedUnsavedFile, openFileId: string) => void
  } = {}
): Promise<ClosedUnsavedFile[]> {
  const failed: ClosedUnsavedFile[] = []
  for (const file of closed) {
    let emptyFile: OpenFile | undefined
    try {
      const state = useAppStore.getState()
      const worktreeId = file.workspace?.worktreeId ?? state.activeWorktreeId
      if (!worktreeId) {
        throw new Error('No active workspace')
      }
      const operationProvenance = captureEditorFileOperationProvenance(
        state,
        worktreeId,
        undefined,
        false,
        file.workspace?.executionHostId
      )
      // Use provenance ownership so a same-ID workspace on another host cannot supply the recovery path.
      const ownerHostId = operationProvenance.generation.route.executionHostId
      const wantedHostId = file.workspace?.executionHostId ?? state.activeWorkspaceExecutionHostId
      const worktree = state.getKnownWorktreeById(
        worktreeId,
        ownerHostId ?? wantedHostId ?? undefined
      )
      if (!worktree || (ownerHostId && wantedHostId && wantedHostId !== ownerHostId)) {
        throw new Error('Workspace owner is ambiguous')
      }
      const context = getEditorFileOperationContext(
        state,
        { worktreeId, operationProvenance },
        worktree.path
      )
      const environmentId =
        context.target.kind === 'environment' ? context.target.environmentId : null
      const assertTabGoesToOwner = (): void => {
        if (runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), worktreeId) !== environmentId) {
          throw new Error("Another host's copy of the workspace is selected")
        }
        // The first layout of a replaced stream drops this tab; a draft's text is not in the file yet.
        if (
          asDirtyDrafts &&
          environmentId &&
          awaitsServerFrames(useAppStore.getState(), environmentId, worktreeId)
        ) {
          throw new Error("The server's layout is not shown yet")
        }
      }
      assertTabGoesToOwner()
      const { createUntitledMarkdownFile } = await loadChunkWithRetry(
        () => import('@/lib/editor/file-operations/create-untitled-markdown'),
        { reloadKey: 'closed-unsaved-files-toast', canRecover: () => false }
      )
      const fileInfo = await createUntitledMarkdownFile(
        worktree.path,
        worktreeId,
        context.connectionId,
        context.target,
        {
          recoveredDocument: {
            originalPath: file.filePath,
            from: file.recoveredFrom,
            ...(asDirtyDrafts ? {} : { content: file.content })
          },
          operationProvenance,
          expectedSshConnectionGeneration: context.expectedSshConnectionGeneration,
          expectedSshTargetId: context.expectedSshTargetId,
          expectedExecutionHostId: context.expectedExecutionHostId,
          assertOperationCurrent: () =>
            assertEditorFileOperationCurrent(
              useAppStore.getState(),
              worktreeId,
              operationProvenance
            )
        }
      )
      if (asDirtyDrafts) {
        emptyFile = {
          ...fileInfo,
          id: fileInfo.filePath,
          isDirty: false,
          runtimeEnvironmentId: environmentId ?? undefined
        }
      }
      assertTabGoesToOwner()
      const store = useAppStore.getState()
      const fileId = await store.openFile(fileInfo, {
        preview: false,
        focusEditor: !asDirtyDrafts,
        newlyCreated: true,
        ...(ownerHostId ? { executionHostId: ownerHostId } : {})
      })
      if (!fileId) {
        throw new Error('The file did not open')
      }
      if (asDirtyDrafts) {
        const runtimeEnvironmentId = useAppStore
          .getState()
          .openFiles.find((open) => open.id === fileId)?.runtimeEnvironmentId
        // Why: our own create's watcher echo would otherwise flag the dirty tab as changed on disk.
        recordSelfWrite(fileInfo.filePath, '', runtimeEnvironmentId, SELF_WRITE_REMOTE_TTL_MS)
        // Why: this create made the file empty; without that baseline every save is refused as stale.
        store.setLastKnownDiskSignature(fileId, getDiskBaselineSignature(''))
        store.setEditorDraft(fileId, file.content)
        store.markFileDirty(fileId, true)
      }
      await new Promise<void>((resolve) => afterPendingEntityTabs(worktreeId, fileId, resolve))
      if (!useAppStore.getState().openFiles.some((open) => open.id === fileId)) {
        throw new Error('The layout refused its tab')
      }
      onOpened?.(file, fileId)
    } catch (error) {
      failed.push(file)
      if (emptyFile) {
        deleteUntouchedUntitledFile(useAppStore.getState, emptyFile)
      }
      console.warn('[editor] could not reopen closed unsaved file', {
        filePath: file.filePath,
        error
      })
    }
  }
  return failed
}

type ClosedFilesHolder = {
  files: readonly ClosedUnsavedFile[] | null
  workspaces: readonly string[]
  /** Whose kept records go with the notice; null for texts another window handed over. */
  notices: (number | null)[]
  reopening: boolean
}
const shownNotices = new Map<string | number, ClosedFilesHolder>()

/** All this window's open notices offer, also texts another closed window handed to it. */
export function offeredUnsavedFiles(): { files: ClosedUnsavedFile[]; workspaces: string[] } {
  const notices = [...shownNotices.values()].filter(({ files }) => files)
  return {
    files: notices.flatMap(({ files }) => files ?? []),
    workspaces: notices.flatMap(({ workspaces }) => workspaces)
  }
}

/** Their workspace is back with these texts, so a notice offering them would open them twice. */
export function withdrawClosedUnsavedFiles(
  environmentId: string | undefined,
  returned: readonly PersistedOpenFile[]
): void {
  const isBack = ({ draft }: ClosedUnsavedFile): boolean =>
    draft !== undefined &&
    (draft.runtimeEnvironmentId ?? undefined) === environmentId &&
    returned.some(
      (file) =>
        (file.executionHostId ?? undefined) === (draft.executionHostId ?? undefined) &&
        isSameUnsavedText(file, draft)
    )
  for (const [toastId, holder] of shownNotices) {
    const files = holder.files?.filter((file) => !isBack(file)) ?? []
    if (files.length === 0) {
      holder.files = null
      shownNotices.delete(toastId)
      toast.dismiss(toastId)
    } else {
      holder.files = files
    }
  }
}

/** A workspace can go in several steps, each closing the file; one notice offers its text. */
function isOfferedAlready({ draft }: ClosedUnsavedFile): boolean {
  return (
    draft !== undefined &&
    [...shownNotices.values()].some(({ files }) =>
      files?.some(
        (file) =>
          file.draft !== undefined &&
          (file.draft.runtimeEnvironmentId ?? undefined) ===
            (draft.runtimeEnvironmentId ?? undefined) &&
          (file.draft.executionHostId ?? undefined) === (draft.executionHostId ?? undefined) &&
          isSameUnsavedText(file.draft, draft)
      )
    )
  )
}

function releaseKept(notices: readonly (number | null)[]): void {
  for (const notice of notices) {
    if (notice !== null) {
      useAppStore.getState().releaseKeptEditorBuffers(notice)
    }
  }
}

/** A removal that closes another window too has one notice, whichever window's texts come first. */
function addToNoticeOfSameRemoval(
  closed: readonly ClosedUnsavedFile[],
  workspaces: readonly string[],
  notice: number | null
): boolean {
  const workspaceIds = new Set(closed.map(({ draft }) => draft?.worktreeId))
  for (const [toastId, holder] of shownNotices) {
    if (
      !holder.files ||
      holder.reopening ||
      (notice !== null && !holder.notices.includes(null)) ||
      !holder.files.some(({ draft }) => draft && workspaceIds.has(draft.worktreeId))
    ) {
      continue
    }
    holder.files = [...holder.files, ...closed]
    holder.workspaces = [...new Set([...holder.workspaces, ...workspaces])]
    holder.notices.push(notice)
    toast.warning(closedUnsavedFilesToastTitle(holder.files.length, holder.workspaces.join(', ')), {
      id: toastId
    })
    return true
  }
  return false
}

/** Toast callbacks retain a clearable holder; dismissal releases kept records and recovered text. */
export function showClosedUnsavedFilesToast(
  files: readonly ClosedUnsavedFile[],
  workspaceLabels: string | readonly string[],
  notice: number | null,
  tooLargeToKeep = 0
): void {
  const closed = files.filter((file) => !isOfferedAlready(file))
  if (closed.length === 0) {
    releaseKept([notice])
    return
  }
  const workspaces = typeof workspaceLabels === 'string' ? [workspaceLabels] : workspaceLabels
  if (tooLargeToKeep === 0 && addToNoticeOfSameRemoval(closed, workspaces, notice)) {
    return
  }
  const holder: ClosedFilesHolder = {
    files: closed,
    workspaces,
    notices: [notice],
    reopening: false
  }
  const toastId = toast.warning(
    closedUnsavedFilesToastTitle(closed.length, workspaces.join(', ')),
    {
      duration: Number.POSITIVE_INFINITY,
      ...(tooLargeToKeep > 0
        ? {
            description: translate(
              'components.workspace.delete.unsavedEdits.tooLargeToKeep',
              '{{count}} files are too large to keep once this message closes. Reopen them now.',
              {
                count: tooLargeToKeep,
                defaultValue_one:
                  '{{count}} file is too large to keep once this message closes. Reopen it now.'
              }
            )
          }
        : {}),
      action: {
        label: translate('components.workspace.delete.unsavedEdits.reopen', 'Reopen'),
        onClick: (event) => {
          event.preventDefault()
          if (holder.reopening || !holder.files) {
            return
          }
          holder.reopening = true
          const asked = holder.files
          void reopenFromNotice(asked, reopenClosedUnsavedFiles).then((failed) => {
            holder.reopening = false
            // Dismiss can release the holder while creation is still in flight.
            if (!holder.files) {
              return
            }
            holder.files = failed.length > 0 ? failed : null
            if (!holder.files) {
              shownNotices.delete(toastId)
              toast.dismiss(toastId)
            }
          })
        }
      },
      onDismiss: () => {
        const files = holder.files
        holder.files = null
        shownNotices.delete(toastId)
        releaseKept(holder.notices)
        if (files) {
          console.warn('[editor] dropped unsaved edits from a removed workspace', {
            filePaths: files.map((file) => file.filePath)
          })
        }
      }
    }
  )
  shownNotices.set(toastId, holder)
}
