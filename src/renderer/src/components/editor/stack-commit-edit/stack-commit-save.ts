import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { refreshGitStatusForWorktree } from '@/components/right-sidebar/source-control/sync/git-status-refresh'
import { rewriteRuntimeGitStackCommitFile } from '@/runtime/source-control/git/runtime-git-stack-commit-client'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { toCommitCompareSnapshot } from '@/store/slices/editor/git/git-status-reconciliation'
import type { StackCommitFileRewriteResult } from '../../../../../shared/git/history/stack-commit-edit-types'
import type { AppStoreApi } from '../save/queue/editor-save-queue-contract'
import {
  effectiveStackCommitOid,
  isCommitDiffTab,
  pinTabToRewrittenCommit,
  remapPinnedTabCommits,
  stackCommitBaseOid,
  stackCommitGitContext
} from './stack-commit-edit-context'
import { hasPushedRewriteConsent } from './stack-commit-pushed-consent'
import { stackCommitReadOnlyMessage } from './stack-commit-read-only-message'
import {
  forgetStackCommitEditability,
  readStackCommitEditability
} from './use-stack-commit-editability'
import type {
  EditorSaveResult,
  EditorSaveTrigger
} from '../save/queue/editor-save-disk-precondition'
import {
  ORCA_EDITOR_FILE_SAVED_EVENT,
  type EditorFileSavedDetail
} from '../autosave/editor-autosave'

/** Points every open commit diff at its rewritten commit; tab ids stay so editor models (and undo) survive. */
function retargetRewrittenCommitTabs(
  store: AppStoreApi,
  rewritten: Record<string, string>,
  pinnedFileId: string | null
): void {
  remapPinnedTabCommits(rewritten)
  const short = (oid: string): string => oid.slice(0, 7)
  const retargetOf = (file: OpenFile): string | undefined => {
    const compare = file.commitCompare
    return compare && isCommitDiffTab(file) && file.id !== pinnedFileId
      ? rewritten[compare.commitOid]
      : undefined
  }
  store.setState((state: AppState) =>
    state.openFiles.some((file) => retargetOf(file) !== undefined)
      ? {
          openFiles: state.openFiles.map((file) => {
            const commitOid = retargetOf(file)
            const compare = file.commitCompare
            if (!commitOid || !compare) {
              return file
            }
            const parentOid = compare.parentOid
              ? (rewritten[compare.parentOid] ?? compare.parentOid)
              : null
            return {
              ...file,
              commitCompare: toCommitCompareSnapshot(
                {
                  commitOid,
                  parentOid,
                  compareRef: short(commitOid),
                  baseRef: parentOid ? short(parentOid) : compare.baseRef
                },
                compare.subject,
                compare.message
              )
            }
          })
        }
      : state
  )
}

function refreshWorktreeAfterRewrite(store: AppStoreApi, file: OpenFile): void {
  const state = store.getState()
  const context = stackCommitGitContext(state, file)
  void refreshGitStatusForWorktree({
    target: context.target,
    ownerHostId: null,
    worktreeId: file.worktreeId,
    worktreePath: context.worktreePath,
    connectionId: context.connectionId,
    deps: state,
    request: { admissionTier: 'interactive' }
  }).catch(() => {})
}

function announceRewrite(result: Exclude<StackCommitFileRewriteResult, { status: 'unchanged' }>) {
  if (result.status === 'conflicted') {
    toast.warning(
      translate(
        'editor.stackCommitEdit.conflicted',
        'Saved into the commit. Replaying the later commits stopped on a conflict; resolve it in Source Control.'
      )
    )
    return
  }
  if (result.autostashConflict) {
    toast.warning(
      translate(
        'auto.components.right.sidebar.SourceControl.rebaseAutostashConflict',
        "Rebased. Your uncommitted changes didn't reapply cleanly; they're saved in the stash."
      )
    )
  }
}

/** Saves a commit diff's edited file by rewriting that commit and replaying the stack on top. */
export async function saveStackCommitFile(
  store: AppStoreApi,
  file: OpenFile,
  filePath: string,
  content: string
): Promise<StackCommitFileRewriteResult | null> {
  const state = store.getState()
  try {
    const result = await rewriteRuntimeGitStackCommitFile(stackCommitGitContext(state, file), {
      commitOid: effectiveStackCommitOid(file)!,
      filePath,
      baseOid: stackCommitBaseOid(state, file.worktreeId),
      content
    })
    if (result.status === 'unchanged') {
      return result
    }
    forgetStackCommitEditability()
    const pinned = file.diffSource === 'combined-commit'
    if (pinned) {
      pinTabToRewrittenCommit(file.id, result.commitOid)
    }
    retargetRewrittenCommitTabs(store, result.rewrittenCommits, pinned ? file.id : null)
    refreshWorktreeAfterRewrite(store, file)
    announceRewrite(result)
    return result
  } catch (error) {
    toast.error(
      translate('editor.stackCommitEdit.failed', "Couldn't save into the commit: {{error}}", {
        error: error instanceof Error ? error.message : String(error)
      })
    )
    return null
  }
}

/** The save queue's writer for single-file commit diff tabs, in place of a working-tree write. */
export async function writeStackCommitTabSave(
  store: AppStoreApi,
  file: OpenFile,
  content: string,
  trigger: EditorSaveTrigger
): Promise<EditorSaveResult> {
  // Autosave and quit never rewrite history behind the user's back; the draft stays dirty.
  if (trigger === 'autosave' || trigger === 'restart') {
    return 'failed'
  }
  const editability = await readStackCommitEditability(file, file.relativePath)
  if (!editability.editable) {
    toast.error(stackCommitReadOnlyMessage(editability))
    return 'failed'
  }
  if (editability.pushed && !hasPushedRewriteConsent(file.id)) {
    toast.error(
      translate(
        'editor.stackCommitEdit.pushedNeedsConsent',
        'This commit is already pushed. Save the tab directly to confirm rewriting it.'
      )
    )
    return 'failed'
  }
  const result = await saveStackCommitFile(store, file, file.relativePath, content)
  if (!result) {
    return 'failed'
  }
  window.dispatchEvent(
    new CustomEvent<EditorFileSavedDetail>(ORCA_EDITOR_FILE_SAVED_EVENT, {
      detail: { fileId: file.id, content, recordViewIds: [file.id] }
    })
  )
  const { editorDrafts, markFileDirty, clearEditorDraft } = store.getState()
  // Typing during the rewrite is newer intent and stays dirty.
  if (editorDrafts[file.id] === undefined || editorDrafts[file.id] === content) {
    markFileDirty(file.id, false)
    clearEditorDraft(file.id)
  }
  return 'written'
}
