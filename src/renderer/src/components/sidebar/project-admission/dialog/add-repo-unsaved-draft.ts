import { getCloneDestinationAutoFill } from '../create/clone-defaults'
import type { AddRepoDialogStep } from './add-repo-dialog-types'

function differsFromDefault(value: string, defaultValue: string): boolean {
  const trimmed = value.trim()
  return trimmed !== '' && trimmed !== defaultValue.trim()
}

/** Whether closing the dialog would lose user input; automatic defaults do not count. */
export function hasUnsavedAddRepoDraft(draft: {
  step: AddRepoDialogStep
  serverPath: string
  prefilledServerPath: string | null
  cloneUrl: string
  cloneDestination: string
  selectedRuntimeEnvironmentId: string | null
  workspaceDir: string | undefined
  remotePath: string
  createName: string
  createParent: string
  createDefaultParent: string
  createKindChoice: 'git' | 'folder' | null
}): boolean {
  return (
    draft.step === 'nested' ||
    differsFromDefault(draft.serverPath, draft.prefilledServerPath ?? '') ||
    draft.cloneUrl.trim() !== '' ||
    differsFromDefault(
      draft.cloneDestination,
      getCloneDestinationAutoFill({
        step: draft.step,
        cloneDestination: '',
        activeRuntimeEnvironmentId: draft.selectedRuntimeEnvironmentId,
        workspaceDir: draft.workspaceDir,
        cloneStepAutoFilled: false
      })?.destination ?? ''
    ) ||
    differsFromDefault(draft.remotePath, '~/') ||
    draft.createName.trim() !== '' ||
    differsFromDefault(draft.createParent, draft.createDefaultParent) ||
    draft.createKindChoice !== null
  )
}
