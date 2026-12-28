import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { basename } from '@/lib/path'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { useAppStore } from '@/store/index'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'
import { showWorkspaceOfText } from './reopen-from-notice'
import { listUnsavedFileNames } from './unsaved-file-name-list'

type RecoveredText = { worktreeId: string; draft: PersistedOpenFile }
type OpenedTexts = {
  workspace: string
  target: string
  targetId: string
  hostId: ExecutionHostId | undefined
  files: string[]
}

/** Says where recovery opened texts when that is not the workspace on screen. */
export function showTextsOpenedOutOfView(
  texts: readonly RecoveredText[],
  openedIn: ReadonlyMap<PersistedOpenFile, string>
): void {
  const notices = new Map<string, OpenedTexts>()
  for (const { worktreeId, draft } of texts) {
    const { openFiles, activeWorktreeId } = useAppStore.getState()
    const file = openFiles.find(({ id }) => id === openedIn.get(draft))
    if (!file || file.worktreeId === activeWorktreeId || isFloatingWorkspaceId(file.worktreeId)) {
      continue
    }
    const key = `${worktreeId}\0${draft.runtimeEnvironmentId ?? ''}\0${file.worktreeId}`
    const notice = notices.get(key) ?? {
      workspace: workspaceName(worktreeId, serverHostId(draft.runtimeEnvironmentId)),
      target: workspaceName(file.worktreeId, serverHostId(file.runtimeEnvironmentId)),
      targetId: file.worktreeId,
      hostId:
        serverHostId(file.runtimeEnvironmentId) ??
        getResolvedExecutionHostIdForWorktree(useAppStore.getState(), file.worktreeId) ??
        undefined,
      files: []
    }
    notice.files.push(basename(file.filePath))
    notices.set(key, notice)
  }
  for (const { workspace, target, targetId, hostId, files } of notices.values()) {
    toast.message(
      translate('editor.recoveredText.openedTitle', 'Recovered unsaved text from {{workspace}}', {
        workspace
      }),
      {
        // Nothing else points to the text.
        duration: Number.POSITIVE_INFINITY,
        description: translate('editor.recoveredText.openedIn', 'Opened in {{target}}: {{files}}', {
          target,
          files: listUnsavedFileNames(files)
        }),
        action: {
          label: translate('editor.recoveredText.show', 'Show'),
          onClick: () => {
            cancelPendingBotThreadOpen()
            showWorkspaceOfText(targetId, hostId)
          }
        }
      }
    )
  }
}

function serverHostId(environmentId: string | null | undefined): ExecutionHostId | undefined {
  return environmentId ? toRuntimeExecutionHostId(environmentId) : undefined
}

export function workspaceName(worktreeId: string, hostId: ExecutionHostId | undefined): string {
  return (
    useAppStore.getState().getKnownWorktreeById(worktreeId, hostId)?.displayName ||
    basename(splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? worktreeId)
  )
}
