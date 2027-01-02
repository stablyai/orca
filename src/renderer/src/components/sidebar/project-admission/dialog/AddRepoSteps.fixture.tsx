import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AddRepoDialogChrome } from './AddRepoDialogChrome'
import { CloneStep } from './AddRepoCloneStep'
import { CreateStep } from './AddRepoCreateStep'
import { RemoteStep } from './AddRepoRemoteStep'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/ledger_snapshots/2024_q3_exports'

const noop = (): void => {}

// Long paths in clone, SSH add and create errors wrap inside the dialog instead of being clipped.
export const cloneLongPathError = defineFixture({
  width: 560,
  render: () => (
    <AddRepoDialogChrome
      isOpen
      step="clone"
      isAdding={false}
      isCloning={false}
      onBack={noop}
      onOpenChange={noop}
    >
      <CloneStep
        cloneUrl="https://github.com/acme/billing.git"
        cloneDestination={LONG_PATH}
        cloneError={`fatal: could not create work tree dir '${LONG_PATH}/billing': Permission denied`}
        cloneProgress={null}
        isCloning={false}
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
      isCloning={false}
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
      isCloning={false}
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

function renderFolderCreation(linkedRepositoryNames?: string): React.JSX.Element {
  return (
    <AddRepoDialogChrome
      isOpen
      step="create"
      isAdding={false}
      isCloning={false}
      onBack={noop}
      onOpenChange={noop}
    >
      <CreateStep
        createName="scratch-notes"
        createParent="/home/dev/projects"
        createKind="folder"
        linkedRepositoryNames={linkedRepositoryNames}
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
}

export const createFolderMode = defineFixture({
  width: 560,
  render: () => renderFolderCreation()
})

export const createFolderFromRepositories = defineFixture({
  width: 560,
  render: () => renderFolderCreation('API, Web')
})

// The parent is a repository, so the note names it and points to the Folder type.
export const createInsideGitRepo = defineFixture({
  width: 560,
  render: () => {
    Reflect.set(window.api, 'runtime', {
      call: async () => ({ ok: true, result: { rootPath: '/home/dev/code' } })
    })
    return (
      <AddRepoDialogChrome
        isOpen
        step="create"
        isAdding={false}
        isCloning={false}
        onBack={noop}
        onOpenChange={noop}
      >
        <CreateStep
          createName="foo"
          createParent="/home/dev/code"
          createKind="git"
          createError={null}
          gitAvailability="available"
          isCreating={false}
          onNameChange={noop}
          onParentChange={noop}
          onKindChange={noop}
          onPickParent={noop}
          onCreate={noop}
        />
      </AddRepoDialogChrome>
    )
  }
})
