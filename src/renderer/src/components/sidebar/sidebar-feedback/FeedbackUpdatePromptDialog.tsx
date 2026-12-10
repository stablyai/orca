import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { stripClientEnvironmentFooter } from '../../../../../shared/feedback/client-environment-info'
import { getKnownNewerUpdate, saveFeedbackTextForRestart } from './feedback-update-prompt'

type FeedbackUpdatePromptDialogProps = {
  hasImages: boolean
  onSendAnyway: () => void
  onClose: () => void
}

export function FeedbackUpdatePromptDialog({
  hasImages,
  onSendAnyway,
  onClose
}: FeedbackUpdatePromptDialogProps): React.JSX.Element | null {
  const t = useTranslate()
  // Mounted only while asking, so download progress does not re-render the feedback dialog.
  const update = useAppStore((s) => getKnownNewerUpdate(s.updateStatus))
  if (!update) {
    return null
  }

  const restartToUpdate = (): void => {
    const text = stripClientEnvironmentFooter(useAppStore.getState().feedbackDraft.feedback).trim()
    if (text) {
      saveFeedbackTextForRestart(text)
    }
    void window.api.updater.quitAndInstall().catch((error: unknown) => {
      console.error('Failed to restart to update before sending feedback:', error)
    })
  }

  const primaryButton =
    update.state === 'available' ? (
      <Button size="sm" onClick={() => void window.api.updater.download()}>
        {t('auto.components.UpdateCard.ec8fe71cfc', 'Update')}
      </Button>
    ) : update.state === 'downloading' ? (
      <Button size="sm" disabled>
        {t('auto.components.UpdateCard.downloadingPercent', 'Downloading... {{percent}}%', {
          percent: Math.round(update.percent)
        })}
      </Button>
    ) : (
      <Button size="sm" onClick={restartToUpdate} disabled={update.installing === true}>
        {update.installing
          ? t('auto.components.UpdateCard.09a55c39b5', 'Installing...')
          : t('auto.components.UpdateCard.68b235d264', 'Restart to Update')}
      </Button>
    )

  return (
    <Dialog open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent size="confirm" initialFocus="cancel">
        <DialogHeader>
          <DialogTitle>
            {t(
              'auto.components.sidebar.SidebarFeedbackDialog.updateFirstTitle',
              'Update Orca first?'
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.sidebar.SidebarFeedbackDialog.updateFirstDescription',
              'Version {{version}} is out and may already fix this.',
              { version: update.version }
            )}
          </DialogDescription>
        </DialogHeader>
        {update.state === 'downloaded' && hasImages ? (
          <DialogWarning>
            {t(
              'auto.components.sidebar.SidebarFeedbackDialog.updateFirstScreenshotsLost',
              "Screenshots won't be kept after the restart."
            )}
          </DialogWarning>
        ) : null}
        <DialogFooter
          start={
            <Button variant="ghost" size="sm" onClick={onSendAnyway}>
              {t('auto.components.sidebar.SidebarFeedbackDialog.sendAnyway', 'Send anyway')}
            </Button>
          }
        >
          <DialogCancel>
            {t('auto.components.sidebar.SidebarFeedbackDialog.8bf619e4cf', 'Cancel')}
          </DialogCancel>
          {primaryButton}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
