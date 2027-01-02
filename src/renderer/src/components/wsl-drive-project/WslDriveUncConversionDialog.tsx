import React from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError, DialogWarning } from '@/components/ui/dialog-parts'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { WslDriveUncConversionRequest } from '#shared/wsl-move/wsl-drive-unc-conversion-types'
import { useWslBridgeWayBack } from '../wsl-move/distro-offline/use-wsl-bridge-way-back'
import { useWslDriveUncConversion } from './use-wsl-drive-unc-conversion'
import { wslDriveUncWorktreeLinksMessage } from './wsl-drive-unc-conversion-copy'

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

/**
 * Confirms opening offline UNC Windows-drive projects at their drive path; nothing changes before
 * Confirm. A refusal offers only what works while offline: Remove, or a retry where one can help.
 */
const WslDriveUncConversionDialog = React.memo(function WslDriveUncConversionDialog() {
  const t = useTranslate()
  const modalData = useAppStoreKey('modalData')
  const request = readRequest(modalData)
  const drivePath = typeof modalData.drivePath === 'string' ? modalData.drivePath : null
  const onRemove = typeof modalData.onRemove === 'function' ? modalData.onRemove : null
  const { step, convert, linkedWorktrees } = useWslDriveUncConversion(request, drivePath, true)
  const wayBack = useWslBridgeWayBack()
  // Main brings the bridge back online for a project it can't convert.
  const isOffline = useAppStoreKey('wslBridgeOffline')
  const busy = step.kind === 'converting'
  if (!request || !drivePath) {
    return null
  }
  const problem = step.kind === 'problem' ? step : null
  const remove = onRemove
    ? (): void => {
        appStoreActions.closeModal()
        onRemove()
      }
    : null
  return (
    <Dialog open onOpenChange={(open) => (!open ? appStoreActions.closeModal() : undefined)}>
      <DialogContent size="confirm" busy={busy}>
        <DialogHeader>
          <DialogTitle>
            {t('wslDriveUnc.convert', 'Open at {{drivePath}}', { drivePath })}
          </DialogTitle>
          <DialogDescription>
            {linkedWorktrees
              ? t(
                  'wslDriveUnc.reviewWorktreeLinks',
                  'Orca pauses this project’s terminals, restarts, and reopens it at {{drivePath}}. Tabs, terminals with their history, chats and settings come along.',
                  { drivePath }
                )
              : t(
                  'wslDriveUnc.review',
                  'Orca pauses this project’s terminals, restarts, and reopens it at {{drivePath}}. Tabs, terminals with their history, chats and settings come along, and paused terminals pick up where they were.',
                  { drivePath }
                )}
          </DialogDescription>
        </DialogHeader>
        {linkedWorktrees ? (
          <DialogWarning className="wrap-anywhere">
            {wslDriveUncWorktreeLinksMessage(linkedWorktrees, t)}
          </DialogWarning>
        ) : null}
        {problem?.messages.map((message) => (
          <DialogError key={message}>{message}</DialogError>
        ))}
        {problem?.lasting ? (
          <p className="text-xs text-muted-foreground">
            {isOffline
              ? wayBack
              : t(
                  'wslDriveUnc.opensThroughWsl',
                  'Orca opens this project through WSL again for now.'
                )}
          </p>
        ) : null}
        <DialogFooter
          start={
            problem && remove ? (
              <Button type="button" variant="ghost" size="sm" onClick={remove}>
                {t('wslMove.offline.remove', 'Remove from Orca…')}
              </Button>
            ) : undefined
          }
        >
          <DialogCancel>{t('wslDriveUnc.cancel', 'Cancel')}</DialogCancel>
          {!problem || problem.retry ? (
            <Button size="sm" disabled={busy} onClick={() => void convert()}>
              {problem
                ? t('components.ui.dialog.tryAgain', 'Try again')
                : t('wslDriveUnc.confirm', 'Restart and convert')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
})

export default WslDriveUncConversionDialog
