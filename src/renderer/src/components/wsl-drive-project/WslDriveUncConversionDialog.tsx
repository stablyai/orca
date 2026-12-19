import React from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { WslDriveUncConversionRequest } from '../../../../shared/wsl-move/wsl-drive-unc-conversion-types'
import { useWslDriveUncConversion } from './use-wsl-drive-unc-conversion'

function readRequest(data: Record<string, unknown>): WslDriveUncConversionRequest | null {
  const ids = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
  return typeof data.distro === 'string'
    ? {
        distro: data.distro,
        repoIds: ids(data.repoIds),
        folderWorkspaceIds: ids(data.folderWorkspaceIds)
      }
    : null
}

/** Confirms converting UNC Windows-drive projects to their drive path; nothing changes before Confirm. */
const WslDriveUncConversionDialog = React.memo(function WslDriveUncConversionDialog() {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const request = readRequest(modalData)
  const drivePath = typeof modalData.drivePath === 'string' ? modalData.drivePath : null
  const { step, convert } = useWslDriveUncConversion(request, drivePath)
  const busy = step.kind === 'converting'
  if (!request || !drivePath) {
    return null
  }
  return (
    <Dialog open onOpenChange={(open) => (!open ? appStoreActions.closeModal() : undefined)}>
      <DialogContent size="confirm" busy={busy}>
        <DialogHeader>
          <DialogTitle>
            {t('wslDriveUnc.convert', 'Open at {{drivePath}}', { drivePath })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'wslDriveUnc.review',
              'Orca pauses this project’s terminals, restarts, and reopens it at {{drivePath}}. Tabs, terminals with their history, chats and settings come along, and paused terminals pick up where they were.',
              { drivePath }
            )}
          </DialogDescription>
        </DialogHeader>
        {step.kind === 'problem'
          ? step.messages.map((message) => <DialogError key={message}>{message}</DialogError>)
          : null}
        <DialogFooter>
          <DialogCancel>{t('wslDriveUnc.cancel', 'Cancel')}</DialogCancel>
          <Button size="sm" disabled={busy} onClick={() => void convert()}>
            {t('wslDriveUnc.confirm', 'Restart and convert')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default WslDriveUncConversionDialog
