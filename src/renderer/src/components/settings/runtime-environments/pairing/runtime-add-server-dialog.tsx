import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { RuntimeHostAccessForm } from '../../../runtime-access/RuntimeHostAccessForm'
import type { RuntimeHostAccessFailure } from '../../../runtime-access/RuntimeHostAccessFailureAlert'
import type { PairingVerificationStage } from '#shared/remote-runtime/pairing/remote-pairing-verification'

type RuntimeAddServerDialogProps = {
  open: boolean
  name: string
  accessLink: string
  busy: boolean
  stage?: PairingVerificationStage | null
  failure: RuntimeHostAccessFailure | null
  onNameChange: (value: string) => void
  onAccessLinkChange: (value: string) => void
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
  onSubmit: (allowLoopback: boolean) => void
}

export function RuntimeAddServerDialog({
  open,
  name,
  accessLink,
  busy,
  stage = null,
  failure,
  onNameChange,
  onAccessLinkChange,
  onClose,
  onCloseAutoFocus,
  onSubmit
}: RuntimeAddServerDialogProps): React.JSX.Element {
  const t = useTranslate()
  const takenNames = useAppStoreKey('runtimeEnvironments')
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose()
        }
      }}
    >
      <DialogContent
        scrollable
        onCloseAutoFocus={onCloseAutoFocus}
        onInteractOutside={preventOutsideDismissWhenDirty(
          () => name.trim() !== '' || accessLink.trim() !== ''
        )}
      >
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.settings.serverList.addTitle', 'Add server')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.settings.serverList.addDescriptionShort',
              'Paste the access link from Share this computer on the other machine.'
            )}
          </DialogDescription>
        </DialogHeader>
        <RuntimeHostAccessForm
          name={name}
          takenNames={takenNames}
          accessLink={accessLink}
          busy={busy}
          stage={stage}
          failure={failure}
          onNameChange={onNameChange}
          onAccessLinkChange={onAccessLinkChange}
          onCancel={onClose}
          onSubmit={onSubmit}
        />
      </DialogContent>
    </Dialog>
  )
}
