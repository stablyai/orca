import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import { normalizePerforceSettings } from '../../../../../shared/perforce/perforce-settings'
import type { PerforceChordAction } from '../../../../../shared/perforce/perforce-file-chord'
import { refreshPerforceOpenedFiles } from './perforce-opened-files'
import { isKnownPerforceWorkspace } from '@/lib/perforce-workspace-detection'
import { perforceTargetForWorktreeRow } from '@/lib/perforce-workspace-target'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { repoMatchesHostIdentity } from '@/store/repos/repo-host-identity'
import {
  runPerforceOperation,
  type PerforceWorkspaceTarget
} from '../../../runtime/runtime-perforce-client'
import { translate } from '@/i18n/i18n'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { perforceAsk } from './perforce-confirm'

export type PerforceChordFile = {
  target: PerforceWorkspaceTarget
  relativePath: string
}

/** The Perforce workspace file in the active editor tab, or null when no chord applies. */
export function readActivePerforceFile(): PerforceChordFile | null {
  const state = useAppStore.getState()
  if (state.activeTabType !== 'editor') {
    return null
  }
  const file = state.openFiles.find((candidate) => candidate.id === state.activeFileId)
  const isFileTab =
    file?.mode === 'edit' || (file?.mode === 'diff' && file.diffSource === 'unstaged')
  // Why the file's host: a same-id workspace on a paired server must not receive this tab's revert.
  const hostId = file ? getOpenFileExecutionHostId(file) : null
  const found = file && hostId ? state.getKnownWorktreeById(file.worktreeId, hostId) : null
  const worktree = found && hostId ? { ...found, hostId: found.hostId ?? hostId } : null
  const repo = worktree
    ? state.repos.find((candidate) =>
        repoMatchesHostIdentity(candidate, worktree.repoId, worktree.hostId)
      )
    : null
  if (!file || !isFileTab || !worktree || !repo || !isFolderRepo(repo)) {
    return null
  }
  const target = perforceTargetForWorktreeRow(worktree, repo.connectionId)
  return isKnownPerforceWorkspace(target)
    ? { target, relativePath: file.relativePath.replaceAll('\\', '/') }
    : null
}

async function openForEdit(file: PerforceChordFile): Promise<void> {
  const result = await runPerforceOperation(
    file.target,
    'edit',
    { filePaths: [file.relativePath] },
    { wake: true }
  )
  if (result.success) {
    toast.success(
      translate('perforce.ui.openedForEdit', 'Opened for edit: {{path}}', {
        path: file.relativePath
      })
    )
  } else {
    toast.error(
      result.error ?? translate('perforce.ui.perforceCommandFailed', 'Perforce command failed')
    )
  }
}

async function revertFile(
  file: PerforceChordFile,
  confirm: ConfirmationDialogContextValue
): Promise<void> {
  const status = await runPerforceOperation(file.target, 'status', {}, { wake: true })
  const entry = status.entries.find((candidate) => candidate.path === file.relativePath)
  if (!entry) {
    toast.info(
      translate('perforce.ui.noChangesToRevert', 'No changes to revert in {{path}}', {
        path: file.relativePath
      })
    )
    return
  }
  const settings = normalizePerforceSettings(useAppStore.getState().settings?.perforce)
  const confirmed = await perforceAsk(confirm)(
    translate(
      'perforce.ui.revertFileConfirm',
      'Revert changes to {{path}}? This cannot be undone.',
      {
        path: file.relativePath
      }
    ),
    settings.confirmDestructiveActions,
    translate('perforce.ui.revertChanges', 'Revert changes'),
    true
  )
  if (!confirmed) {
    return
  }
  const result = await runPerforceOperation(
    file.target,
    'discard',
    { entries: [entry] },
    { wake: true }
  )
  if (result.success) {
    toast.success(
      translate('perforce.ui.revertedFile', 'Reverted: {{path}}', { path: file.relativePath })
    )
  } else {
    toast.error(
      result.error ?? translate('perforce.ui.perforceCommandFailed', 'Perforce command failed')
    )
  }
}

export async function runPerforceChordAction(
  action: PerforceChordAction,
  file: PerforceChordFile,
  confirm: ConfirmationDialogContextValue
): Promise<void> {
  try {
    await (action === 'edit' ? openForEdit(file) : revertFile(file, confirm))
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error))
  }
  // Why: the "E" tab marker and panel poll on a timer; refresh now so the change shows immediately.
  void refreshPerforceOpenedFiles(file.target)
}
