import { toast } from 'sonner'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import { saveOpenDraftsNow } from '@/lib/workspace/persistence/open-draft-save'
import { isInSavedSession } from '@/store/slices/editor/closing/files-to-ask-about-on-close'
import { useAppStore } from '@/store/index'
import { worktreeMatchesHost } from '@/store/slices/worktrees/listing/worktree-host-ownership'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { workspaceName } from './text-opened-out-of-view-notice'
import { listUnsavedFileNames } from './unsaved-file-name-list'
import { currentUnsavedText } from './removal-unsaved-editor-files'

/** The files each worktree's notice named; one the user closed stays closed while they stay the same. */
const noticed = new Map<string, string>()
const toastId = (worktreeId: string): string => `kept-worktree-text:${worktreeId}`

/** Says that texts without a copy are kept; `texts` are all of them, so other worktrees' notices end. */
export async function showTextsLeftInKeptWorktrees(
  texts: readonly PersistedOpenFile[]
): Promise<void> {
  const byWorktree = Map.groupBy(texts, ({ worktreeId }) => worktreeId)
  for (const worktreeId of noticed.keys()) {
    if (!byWorktree.has(worktreeId)) {
      noticed.delete(worktreeId)
      toast.dismiss(toastId(worktreeId))
    }
  }
  const unnoticed = [...byWorktree].filter(([id, drafts]) => noticed.get(id) !== filesKey(drafts))
  if (unnoticed.length === 0) {
    return
  }
  try {
    await saveOpenDraftsNow()
  } catch (error) {
    console.warn('[editor] could not save the text of an unlisted workspace', error)
    return
  }
  for (const [worktreeId, all] of unnoticed) {
    const drafts = all.filter(isSaved)
    if (
      drafts.length === 0 ||
      isListed(worktreeId) ||
      noticed.get(worktreeId) === filesKey(drafts)
    ) {
      continue
    }
    noticed.set(worktreeId, filesKey(drafts))
    toast.message(
      translate('editor.recoveredText.keptTitle', "{{workspace}} isn't listed right now", {
        workspace: workspaceName(worktreeId, LOCAL_EXECUTION_HOST_ID)
      }),
      {
        id: toastId(worktreeId),
        // Nothing else points to the text.
        duration: Number.POSITIVE_INFINITY,
        description: translate(
          'editor.recoveredText.keptUntilListed',
          'Your unsaved text in {{files}} is kept and comes back when it is listed again.',
          { files: listUnsavedFileNames(drafts.map(({ filePath }) => basename(filePath))) }
        )
      }
    )
  }
}

const filesKey = (drafts: readonly PersistedOpenFile[]): string =>
  drafts.map(({ filePath }) => filePath).join('\0')

/** Another host's workspace can have the same id. */
function isListed(worktreeId: string): boolean {
  const rows = selectWorktreesByRepo(useAppStore.getState())[getRepoIdFromWorktreeId(worktreeId)]
  return (
    rows?.some(
      (row) => row.id === worktreeId && worktreeMatchesHost(row, LOCAL_EXECUTION_HOST_ID)
    ) ?? false
  )
}

function isSaved({ worktreeId, filePath, dirtyDraftContent }: PersistedOpenFile): boolean {
  const state = useAppStore.getState()
  return state.openFiles.some(
    (file) =>
      file.worktreeId === worktreeId &&
      file.filePath === filePath &&
      currentUnsavedText(state, file) === dirtyDraftContent &&
      isInSavedSession(state, file)
  )
}
