import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogWarning } from '@/components/ui/dialog-parts'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useWslBridgeDistroRegistry } from '@/components/wsl-move/wsl-bridge-distro-registry'
import { wslDistroNotInstalled } from '@/components/wsl-move/wsl-bridge-offline'
import { wslUncPathSubject } from '#shared/file-access/wsl-paths'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { useTranslate } from '@/i18n/use-translate'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { WorktreeRemovalTarget } from '#shared/worktree/removal/removal'
import type { SshWorkspaceForgetResolution } from './ssh-workspace-forget-resolution'
import { useRemovalUnsavedFiles } from './use-removal-unsaved-files'
import { unsavedFilesLine } from './removal-unsaved-files'
import { useRemovalLostTextLines } from './use-removal-lost-texts'
import type { SshConnectionStatus } from '#shared/remote-runtime/ssh/ssh-types'
import { errorMessage } from '#shared/errors/error-message'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import {
  readWorktreeDeleteIdentities,
  resolveWorktreeBatchDeleteTargets
} from './worktree-delete-request'
import { showWorkspaceListChangedToast } from '../../worktree-list/listing/stale-workspace-list-toast'
import { leaveActiveWorktreeBeingDeleted } from '@/lib/workspace/activation/active-worktree-removal-successor'
import { appStoreActions } from '@/store/actions'

type LocalWorkspaceForgetResolution =
  | { kind: 'local-unprovenanced'; executionHostId: ExecutionHostId }
  | { kind: 'missing-project'; executionHostId: ExecutionHostId }

type WorkspaceForgetResolution = SshWorkspaceForgetResolution | LocalWorkspaceForgetResolution

type ForgetSshWorkspaceModalData = {
  worktreeId: string
  worktreeDeleteIdentities?: unknown
  displayName: string
  resolution: WorkspaceForgetResolution
}

function isForgetModalData(data: unknown): data is ForgetSshWorkspaceModalData {
  if (!data || typeof data !== 'object') {
    return false
  }
  const candidate = data as Partial<ForgetSshWorkspaceModalData>
  return typeof candidate.worktreeId === 'string' && candidate.resolution != null
}

function forgetResolutionHostId(resolution: WorkspaceForgetResolution): ExecutionHostId | null {
  if (resolution.kind === 'saved' || resolution.kind === 'ghost') {
    return toSshExecutionHostId(resolution.targetId)
  }
  if (
    resolution.kind === 'wsl-offline' ||
    resolution.kind === 'local-unprovenanced' ||
    resolution.kind === 'missing-project'
  ) {
    return resolution.executionHostId
  }
  return null
}

export function ForgetSshWorkspaceDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const closeModal = appStoreActions.closeModal
  const hostLabel = useAppStoreFields(
    ['modalData', 'sshTargetLabels', 'removedSshTargetLabels'],
    (s) => {
      const resolution = isForgetModalData(s.modalData) ? s.modalData.resolution : null
      const targetId =
        resolution?.kind === 'saved' || resolution?.kind === 'ghost'
          ? resolution.targetId
          : undefined
      if (!targetId) {
        return ''
      }
      // Retain removed-host labels for ghost workspaces before falling back to raw IDs.
      return s.sshTargetLabels.get(targetId) ?? s.removedSshTargetLabels.get(targetId) ?? targetId
    }
  )
  const connectionStatus = useAppStoreFields(
    ['modalData', 'sshConnectionStates'],
    (s): SshConnectionStatus | undefined => {
      const resolution = isForgetModalData(s.modalData) ? s.modalData.resolution : null
      return resolution?.kind === 'saved'
        ? s.sshConnectionStates.get(resolution.targetId)?.status
        : undefined
    }
  )
  const registry = useWslBridgeDistroRegistry((s) => s.registry)
  const [busy, setBusy] = useState(false)
  const mountedRef = useMountedRef()
  const unsavedTargets = useMemo(
    () =>
      isForgetModalData(modalData) && modalData.resolution.kind !== 'not-ssh'
        ? [
            {
              id: modalData.worktreeId,
              hostId: forgetResolutionHostId(modalData.resolution) ?? undefined
            }
          ]
        : [],
    [modalData]
  )
  const unsavedFiles = useRemovalUnsavedFiles(unsavedTargets, unsavedTargets.length > 0)
  const lostTextLines = useRemovalLostTextLines(unsavedTargets)

  if (!isForgetModalData(modalData)) {
    return null
  }
  const { worktreeId, displayName, resolution } = modalData
  // A Windows drive seen through the distro keeps its files.
  const goneDistro =
    resolution.kind === 'wsl-offline' &&
    wslDistroNotInstalled(registry, resolution.distro) &&
    !wslUncPathSubject(splitWorktreeIdForFilesystem(worktreeId)?.worktreePath ?? '')?.drive
      ? resolution.distro
      : null
  const isLocalFilesStayForget =
    resolution.kind === 'local-unprovenanced' ||
    (resolution.kind === 'missing-project' &&
      resolution.executionHostId === LOCAL_EXECUTION_HOST_ID)
  // The workspace's named SSH target, or its own local host, is the host confirmed for removal.
  const removalTarget: WorktreeRemovalTarget = {
    id: worktreeId,
    executionHostId: forgetResolutionHostId(resolution)
  }

  // Why (STA-11912): a replacement at the same host and id must not inherit this confirmation.
  const selectedIdentities = readWorktreeDeleteIdentities(modalData.worktreeDeleteIdentities)
  const isSelectedWorkspaceCurrent = (): boolean => {
    if (selectedIdentities.length !== 1) {
      return false
    }
    const state = useAppStore.getState()
    const targets = resolveWorktreeBatchDeleteTargets(selectedIdentities, (id, hostId) =>
      getWorktreeOnHostFromState(state, id, hostId)
    )
    return targets?.length === 1
  }
  const refuseReplacedSelection = (): void => {
    showWorkspaceListChangedToast()
    if (mountedRef.current) {
      setBusy(false)
    }
    closeModal()
  }

  const done = (): void => {
    if (mountedRef.current) {
      setBusy(false)
      closeModal()
    }
  }

  // Forget only Orca’s records; remote files, worktrees and branches survive.
  const handleForget = async (): Promise<void> => {
    if (!isSelectedWorkspaceCurrent()) {
      refuseReplacedSelection()
      return
    }
    const confirmedDiscards = confirmUnsavedDiscard(useAppStore.getState, unsavedTargets)
    setBusy(true)
    try {
      const removal = useAppStore
        .getState()
        .removeWorktree(removalTarget, false, { mode: 'forget-local', confirmedDiscards })
      leaveActiveWorktreeBeingDeleted([
        { id: removalTarget.id, hostId: removalTarget.executionHostId ?? undefined }
      ])
      const result = await removal
      if (!result.ok) {
        toast.error(result.error)
        if (mountedRef.current) {
          setBusy(false)
        }
        return
      }
      done()
    } catch (err) {
      toast.error(errorMessage(err))
      if (mountedRef.current) {
        setBusy(false)
      }
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (!open ? closeModal() : undefined)}>
      <DialogContent size="confirm" surface="security" busy={busy} initialFocus="cancel">
        <DialogHeader>
          <DialogTitle>
            {t(
              'components.sidebar.ForgetSshWorkspaceDialog.removeFromOrcaTitle',
              'Remove {{name}} from Orca?',
              { name: displayName }
            )}
          </DialogTitle>
          <DialogDescription>
            {goneDistro
              ? t(
                  'wslMove.offline.removeNotInstalled',
                  'This only removes {{name}} from Orca. Its files were in {{distro}}, which WSL no longer lists as installed.',
                  { name: displayName, distro: goneDistro }
                )
              : resolution.kind === 'wsl-offline'
                ? t(
                    'components.sidebar.ForgetSshWorkspaceDialog.wslOfflineLine',
                    '{{name}} has files in {{distro}}, which Orca no longer opens from Windows. Orca stops its terminals and forgets it, leaving every file where it is.',
                    { name: displayName, distro: resolution.distro }
                  )
                : isLocalFilesStayForget
                  ? t(
                      'components.sidebar.ForgetSshWorkspaceDialog.localFilesStayLine',
                      'This only removes {{name}} from Orca. Its terminals and agents will be stopped, and its files stay on your disk.',
                      { name: displayName }
                    )
                  : resolution.kind === 'missing-project'
                    ? t(
                        'components.sidebar.ForgetSshWorkspaceDialog.missingProjectFilesStayLine',
                        'This only removes {{name}} from Orca. Its terminals and agents will be stopped, and its files stay where they are.',
                        { name: displayName }
                      )
                    : resolution.kind !== 'saved'
                      ? t(
                          'components.sidebar.ForgetSshWorkspaceDialog.ghostHostLine',
                          '{{host}} is no longer a saved host. Its files stay on it.',
                          { host: hostLabel }
                        )
                      : // Why only disconnected: other states may still recover, so the copy stays neutral.
                        connectionStatus === 'disconnected'
                        ? t(
                            'components.sidebar.ForgetSshWorkspaceDialog.disconnectedHostLine',
                            '{{host}} isn’t connected. Its files stay on the host.',
                            { host: hostLabel }
                          )
                        : t(
                            'components.sidebar.ForgetSshWorkspaceDialog.filesStayLine',
                            'Its files stay on {{host}}.',
                            { host: hostLabel }
                          )}
          </DialogDescription>
        </DialogHeader>

        {unsavedFiles.length > 0 ? (
          <DialogWarning>{unsavedFilesLine(unsavedFiles, t)}</DialogWarning>
        ) : null}
        {lostTextLines.map((line) => (
          <DialogWarning key={line}>{line}</DialogWarning>
        ))}

        <DialogFooter>
          <DialogCancel>
            {t('auto.components.sidebar.ForgetSshWorkspaceDialog.cancel', 'Cancel')}
          </DialogCancel>
          <Button size="sm" onClick={() => void handleForget()} disabled={busy}>
            {busy
              ? t('components.sidebar.ForgetSshWorkspaceDialog.removing', 'Removing…')
              : t('auto.components.sidebar.ForgetSshWorkspaceDialog.forget', 'Remove from Orca')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default ForgetSshWorkspaceDialog
