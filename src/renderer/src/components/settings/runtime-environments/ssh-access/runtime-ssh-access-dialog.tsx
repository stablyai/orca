import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import type { ManagedOrcadPreloadApi } from '../../../../../../preload/api/runtime/managed-orcad-api'
import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { RuntimeSshAccessControl } from './RuntimeSshAccessControl'

export function RuntimeSshAccessDialog({
  open,
  api,
  environment,
  targets,
  onOpenChange,
  onChanged
}: {
  open: boolean
  api: Pick<ManagedOrcadPreloadApi, 'linkSshAccess' | 'unlinkSshAccess'>
  environment: PublicKnownRuntimeEnvironment
  targets: SshTarget[]
  onOpenChange: (open: boolean) => void
  onChanged: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [dirty, setDirty] = useState(false)
  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      setDirty(false)
    }
    onOpenChange(nextOpen)
  }
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        onPointerDownOutside={preventOutsideDismissWhenDirty(() => dirty)}
        onInteractOutside={preventOutsideDismissWhenDirty(() => dirty)}
      >
        <DialogHeader>
          <DialogTitle>
            {t(
              'auto.components.settings.serverList.sshDialogTitle',
              'Connect {{name}} through SSH',
              { name: environment.name }
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.serverList.sshDialogDescription',
              'Tunnel through an SSH host if you can’t reach the server directly.'
            )}
          </DialogDescription>
        </DialogHeader>
        <RuntimeSshAccessControl
          api={api}
          environment={environment}
          targets={targets}
          onChanged={() => {
            onChanged()
            handleOpenChange(false)
          }}
          onDirtyChange={setDirty}
          footerStart={
            <Button type="button" variant="ghost" size="sm" onClick={() => handleOpenChange(false)}>
              {t('auto.components.settings.serverList.cancel', 'Cancel')}
            </Button>
          }
        />
      </DialogContent>
    </Dialog>
  )
}
