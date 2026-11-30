import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { QoderManagedAccountSummary } from '../../../../../../shared/agent-accounts/managed-account-types'
import {
  MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH,
  getManagedAccountPrimaryLabel
} from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'

export function QoderAccountDialogs({
  renameTarget,
  removeTarget,
  busy,
  onCloseRename,
  onConfirmRename,
  onCloseRemove,
  onConfirmRemove
}: {
  renameTarget: QoderManagedAccountSummary | null
  removeTarget: QoderManagedAccountSummary | null
  busy: boolean
  onCloseRename: () => void
  onConfirmRename: (accountId: string, displayName: string | null) => Promise<void>
  onCloseRemove: () => void
  onConfirmRemove: (accountId: string) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [nameInput, setNameInput] = useState('')

  useEffect(() => {
    setNameInput(renameTarget?.displayName ?? '')
  }, [renameTarget])

  return (
    <>
      <Dialog open={renameTarget !== null} onOpenChange={(open) => !open && onCloseRename()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('accounts.qoder.renameTitle', 'Rename Qoder account')}</DialogTitle>
            <DialogDescription>
              {t(
                'accounts.qoder.renameDescription',
                'Give this Qoder account a custom label in Orca. Leave blank to show its sign-in email.'
              )}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              if (renameTarget) {
                void onConfirmRename(renameTarget.id, nameInput.trim() || null)
              }
            }}
            className="space-y-4"
          >
            <Input
              value={nameInput}
              onChange={(event) => setNameInput(event.target.value)}
              maxLength={MANAGED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH}
              placeholder={renameTarget?.email ?? ''}
              autoFocus
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onCloseRename}>
                {t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
              </Button>
              <Button type="submit" disabled={busy}>
                {t('accounts.qoder.saveName', 'Save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={removeTarget !== null} onOpenChange={(open) => !open && onCloseRemove()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('accounts.qoder.removeTitle', 'Remove Qoder account?')}</DialogTitle>
            <DialogDescription>
              {t(
                'accounts.qoder.removeDescription',
                'Remove {{account}} from Orca? Its isolated Qoder credentials in Orca will be deleted. Your system ~/.qoder login will not be affected.',
                { account: removeTarget ? getManagedAccountPrimaryLabel(removeTarget) : '' }
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={onCloseRemove}>
              {t('auto.components.settings.AccountsPane.dbb9626ed1', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                if (removeTarget) {
                  void onConfirmRemove(removeTarget.id)
                }
              }}
            >
              {t('auto.components.settings.AccountsPane.db209ee572', 'Remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
