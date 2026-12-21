import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AddRepoDialogChrome } from './AddRepoDialogChrome'
import { CloneStep } from './AddRepoCloneStep'
import { CreateStep } from './AddRepoCreateStep'
import { RemoteStep } from './AddRepoRemoteStep'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/ledger_snapshots/2024_q3_exports'

const noop = (): void => {}

const cloning = {
  stage: 'cloning' as const,
  folderName: 'billing',
  destination: '/home/dev/projects',
  progress: { phase: 'Receiving objects', percent: 42 },
  cancel: noop
}

export const cloneInProgress = defineFixture({
  width: 560,
  render: () => (
    <AddRepoDialogChrome
      isOpen
      step="clone"
      isAdding={false}
      cloneActivity={cloning}
      onBack={noop}
      onOpenChange={noop}
    >
      <CloneStep
        cloneUrl="https://github.com/acme/billing.git"
        cloneDestination="/home/dev/projects"
        cloneError={null}
        cloneActivity={cloning}
        onUrlChange={noop}
        onDestChange={noop}
        onPickDestination={noop}
        onClone={noop}
      />
    </AddRepoDialogChrome>
  )
})

// Long paths in clone, SSH add and create errors wrap inside the dialog instead of being clipped.
export const cloneLongPathError = defineFixture({
  width: 560,
  render: () => (
    <AddRepoDialogChrome
      isOpen
      step="clone"
      isAdding={false}
      cloneActivity={null}
      onBack={noop}
      onOpenChange={noop}
    >
      <CloneStep
        cloneUrl="https://github.com/acme/billing.git"
        cloneDestination={LONG_PATH}
        cloneError={`fatal: could not create work tree dir '${LONG_PATH}/billing': Permission denied`}
        cloneActivity={null}
        onUrlChange={noop}
        onDestChange={noop}
        onPickDestination={noop}
        onClone={noop}
      />
    </AddRepoDialogChrome>
  )
})

export const remoteLongPathError = defineFixture({
  width: 560,
  render: () => (
    <AddRepoDialogChrome
      isOpen
      step="remote"
      isAdding={false}
      cloneActivity={null}
      onBack={noop}
      onOpenChange={noop}
    >
      <RemoteStep
        sshTargets={[
          {
            id: 'devbox',
            label: 'devbox',
            host: 'devbox.example.com',
            port: 22,
            username: 'dev',
            state: { targetId: 'devbox', status: 'connected', error: null, reconnectAttempt: 0 }
          }
        ]}
        selectedTargetId="devbox"
        remotePath={LONG_PATH}
        remoteError={`ENOENT: no such file or directory, stat '${LONG_PATH}'`}
        isAddingRemote={false}
        onSelectTarget={noop}
        onRemotePathChange={noop}
        onAdd={noop}
        onConnectTarget={async () => {}}
        server={{ environmentId: 'env-1', label: 'Dev server', onTargetsChanged: noop }}
      />
    </AddRepoDialogChrome>
  )
})

export const createLongPathError = defineFixture({
  width: 560,
  render: () => (
    <AddRepoDialogChrome
      isOpen
      step="create"
      isAdding={false}
      cloneActivity={null}
      onBack={noop}
      onOpenChange={noop}
    >
      <CreateStep
        createName="2024_q3_exports"
        createParent={LONG_PATH}
        createKind="git"
        createError={`EACCES: permission denied, mkdir '${LONG_PATH}/2024_q3_exports'`}
        isCreating={false}
        onNameChange={noop}
        onParentChange={noop}
        onKindChange={noop}
        onPickParent={noop}
        onCreate={noop}
      />
    </AddRepoDialogChrome>
  )
})

export const createFolderMode = defineFixture({
  width: 560,
  render: () => (
    <AddRepoDialogChrome
      isOpen
      step="create"
      isAdding={false}
      cloneActivity={null}
      onBack={noop}
      onOpenChange={noop}
    >
      <CreateStep
        createName="scratch-notes"
        createParent="/home/dev/projects"
        createKind="folder"
        createError={null}
        gitAvailability="unavailable"
        runtimeEnvironmentId="env-1"
        manualParentEntry
        isCreating={false}
        onNameChange={noop}
        onParentChange={noop}
        onKindChange={noop}
        onPickParent={noop}
        onCreate={noop}
      />
    </AddRepoDialogChrome>
  )
})
