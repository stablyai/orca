import { translate } from '../../../i18n/mobile-i18n'

/** A create whose reply was lost, or whose resend was refused: it may exist, so another could be a second one. */
export function uncertainCreateMessage(inFolder: boolean): string {
  return inFolder
    ? translate(
        'components.newWorkspaceCreateSubmit.uncertainFolderCreate',
        'This worktree may have been created. Check the folder before creating another.'
      )
    : translate(
        'components.newWorkspaceCreateSubmit.uncertainCreate',
        'This workspace may have been created. Check your workspaces before creating another.'
      )
}

/** The create skipped setup, and the form that could review it has closed. */
export function setupChangedMessage(): string {
  return translate(
    'newWorkspace.createdSetupReview.changedAfterClose',
    "Setup didn't run: this workspace's orca.yaml is different from the one you approved."
  )
}

/** The folder screen still owns a create for this repository. */
export function folderCreateBusyMessage(): string {
  return translate(
    'components.newWorkspaceCreateSubmit.folderCreateBusy',
    'A worktree in this repository is still being created or checked. It shows in the folder once it lands.'
  )
}

/** Localized message when the host rejects a workspace create because its creation ledger is full. */
export function hostCreateCapacityMessage(): string {
  return translate('tasks.worktreeCreateRetry.hostBusy', 'This host is busy — try again shortly.')
}

export function connectBeforeCreateMessage(repo: string): string {
  return translate(
    'newWorkspace.errors.connectBeforeCreate',
    'Connect {{repo}} before creating a workspace.',
    { repo }
  )
}

export function selectedAgentDisabledMessage(): string {
  return translate(
    'newWorkspace.errors.selectedAgentDisabled',
    'Selected agent is disabled. Choose an enabled agent before creating.'
  )
}

export function projectUnavailableOnHostMessage(): string {
  return translate(
    'newWorkspace.errors.projectUnavailableOnHost',
    "This item's project isn't available on this host."
  )
}

export function chooseSetupScriptMessage(): string {
  return translate(
    'newWorkspace.errors.chooseSetupScript',
    'Choose whether to run the setup script.'
  )
}

export function createWorkspaceErrorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : translate('tasks.worktreeCreateRetry.createFailed', 'Failed to create workspace')
}

export function parentProjectChangedMessage(): string {
  return translate(
    'newWorkspace.launcher.parentProjectChanged',
    'Choose a parent in the same project as the new workspace.'
  )
}

export function parentUnconfirmedMessage(): string {
  return translate(
    'newWorkspace.launcher.parentUnconfirmed',
    'Workspace created. Check its position in the workspace list. Orca couldn’t confirm its parent.'
  )
}
