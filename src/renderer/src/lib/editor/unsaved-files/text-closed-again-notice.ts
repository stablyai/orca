// A recovered file whose tab another client closes too: its text stays kept here and is offered in a
// notice, so the two clients cannot open and close it in turns.

import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import { useAppStore } from '@/store/index'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { listUnsavedFileNames } from './unsaved-file-name-list'
import { closedUnsavedFilesToastTitle } from './closed-unsaved-files-toast'

type FileRef = Pick<PersistedOpenFile, 'worktreeId' | 'filePath'> & {
  runtimeEnvironmentId?: string | null
}

/** Files that recovery opened in this run. */
const recoveredFiles = new Set<string>()
/** The texts each workspace's notice offers or offered. */
const offered = new Map<string, string>()

const workspaceKeyOf = ({ runtimeEnvironmentId, worktreeId }: FileRef): string =>
  `${runtimeEnvironmentId}\0${worktreeId}`
const fileKeyOf = (file: FileRef): string => `${workspaceKeyOf(file)}\0${file.filePath}`

export function noteRecoveredFile(file: FileRef | undefined): void {
  if (file?.runtimeEnvironmentId) {
    recoveredFiles.add(fileKeyOf(file))
  }
}

/** Only the user opens it again in this run. */
export function isClosedAgain(draft: PersistedOpenFile): boolean {
  return recoveredFiles.has(fileKeyOf(draft))
}

export function offerTextsClosedAgain(drafts: readonly PersistedOpenFile[]): void {
  const byWorkspace = new Map<string, PersistedOpenFile[]>()
  for (const draft of drafts) {
    const key = workspaceKeyOf(draft)
    byWorkspace.set(key, [...(byWorkspace.get(key) ?? []), draft])
  }
  for (const [key, texts] of byWorkspace) {
    const look = JSON.stringify(texts.map((text) => [text.filePath, text.dirtyDraftContent]))
    if (offered.get(key) !== look) {
      offered.set(key, look)
      showNotice(key, texts)
    }
  }
}

function showNotice(key: string, texts: readonly PersistedOpenFile[]): void {
  const [{ worktreeId, runtimeEnvironmentId }] = texts as [PersistedOpenFile]
  const hostId: ExecutionHostId | undefined = runtimeEnvironmentId
    ? toRuntimeExecutionHostId(runtimeEnvironmentId)
    : undefined
  const workspace =
    useAppStore.getState().getKnownWorktreeById(worktreeId, hostId)?.displayName ||
    basename(splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? worktreeId)
  toast.warning(closedUnsavedFilesToastTitle(texts.length, workspace), {
    id: `text-closed-again:${key}`,
    duration: Number.POSITIVE_INFINITY,
    description: listUnsavedFileNames(texts.map(({ filePath }) => basename(filePath))),
    action: {
      label: translate('components.workspace.delete.unsavedEdits.reopen', 'Reopen'),
      onClick: () => {
        texts.forEach((text) => recoveredFiles.delete(fileKeyOf(text)))
        offered.delete(key)
        // A new object makes the recovery look again.
        useAppStore.setState(({ strandedEditorDrafts }) => ({
          strandedEditorDrafts: { ...strandedEditorDrafts }
        }))
      }
    }
  })
}
