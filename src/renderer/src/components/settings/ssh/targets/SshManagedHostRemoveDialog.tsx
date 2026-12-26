import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { getManagedOrcadClaimEnvironmentIds } from '../../../../../../shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'

/** Main refuses to remove a host its managed server still holds; only Stop or Forget frees it. */
export function isManagedServerSshHost(
  target: Pick<SshTarget, 'orcadFence' | 'orcadProvisioning'>
): boolean {
  return target.orcadFence !== undefined || target.orcadProvisioning !== undefined
}

/**
 * A claim naming no loaded server is abandoned setup with nothing to Stop or Forget; main decides.
 * First setup never claims a host with direct workspaces, so those mean a conversion still needs them.
 */
export function refusesManagedSshHostRemoval(
  target: Pick<SshTarget, 'orcadFence' | 'orcadProvisioning'>,
  hasDirectWorkspaces: boolean
): boolean {
  const { runtimeEnvironmentCatalogHydrated, runtimeEnvironments } = useAppStore.getState()
  return (
    isManagedServerSshHost(target) &&
    (hasDirectWorkspaces ||
      !runtimeEnvironmentCatalogHydrated ||
      getManagedOrcadClaimEnvironmentIds(target).some((id) =>
        runtimeEnvironments.some((environment) => environment.id === id)
      ))
  )
}

export function SshManagedHostRemoveDialog({
  label,
  onClose
}: {
  label: string | null
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const openManagedServers = (): void => {
    useAppStore
      .getState()
      .openSettingsTarget({ pane: 'servers', repoId: null, sectionId: 'managed-servers' })
    onClose()
  }
  return (
    <Dialog open={label !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="confirm" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t(
              'auto.components.settings.SshTargetDestructiveActions.916f480036',
              'Remove SSH target'
            )}
          </DialogTitle>
          <DialogDescription className="break-words">
            {t(
              'auto.components.settings.sshManagedHostRemove.descriptionServerHost',
              'Orca runs on {{label}}. In Remote Orca Servers, open the ⋯ menu on {{label}} and choose Stop… to remove Orca from the host, or Forget… if the host is gone. Then you can remove this SSH host.',
              { label: label ?? '' }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            {t('auto.components.settings.SshDestructiveActionDialog.895b216267', 'Cancel')}
          </Button>
          <Button size="sm" onClick={openManagedServers}>
            {t('auto.components.settings.sshManagedHostRemove.2ca95e9fd7', 'Manage remote servers')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
