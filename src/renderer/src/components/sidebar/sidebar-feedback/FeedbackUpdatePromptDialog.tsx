import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError, DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  getKnownNewerUpdate,
  hasFeedbackTextSavedForRestart,
  takeFeedbackTextSavedForRestart
} from './feedback-update-prompt'

const FOCUS_RING_REVEAL_KEYS = new Set(['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])

type FeedbackUpdatePromptDialogProps = {
  hasImages: boolean
  onSendAnyway: () => void
  onClose: () => void
}

export function FeedbackUpdatePromptDialog({
  hasImages,
  onSendAnyway,
  onClose
}: FeedbackUpdatePromptDialogProps): React.JSX.Element {
  const t = useTranslate()
  // Mounted only while asking, so download progress does not re-render the feedback dialog.
  const update = useAppStore((s) => getKnownNewerUpdate(s.updateStatus))
  // Keep the version on screen if the update fails or leaves these states while asking.
  const [shownVersion, setShownVersion] = useState(update?.version ?? '')
  // Promise the text comes back only if the parent's save actually landed.
  const [textSaved] = useState(hasFeedbackTextSavedForRestart)
  // Keep real focus on Cancel on open, but hide its focus ring until keyboard navigation.
  const [suppressInitialFocusRing, setSuppressInitialFocusRing] = useState(true)
  // No Radix trigger here, so closing would otherwise drop focus to the body.
  const [returnFocusTo] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null
  )
  if (update && update.version !== shownVersion) {
    setShownVersion(update.version)
  }

  // An automatic install restarts as soon as the download finishes, so warn while downloading too.
  const restartAhead = update?.state === 'downloading' || update?.state === 'downloaded'
  const restartToUpdate = (): void => {
    void window.api.updater.quitAndInstall().catch((error: unknown) => {
      console.error('Failed to restart to update before sending feedback:', error)
    })
  }

  const primaryButton = !update ? null : update.state === 'available' ? (
    <Button size="sm" onClick={() => void window.api.updater.download()}>
      {t('auto.components.UpdateCard.ec8fe71cfc', 'Update')}
    </Button>
  ) : update.state === 'downloading' ? (
    <Button size="sm" disabled>
      <span className="tabular-nums">
        {t('auto.components.UpdateCard.downloadingPercent', 'Downloading... {{percent}}%', {
          percent: Math.round(update.percent)
        })}
      </span>
    </Button>
  ) : (
    <Button size="sm" onClick={restartToUpdate} disabled={update.installing === true}>
      {update.installing
        ? t('auto.components.UpdateCard.09a55c39b5', 'Installing...')
        : t('auto.components.UpdateCard.68b235d264', 'Restart to Update')}
    </Button>
  )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          // Backing out without restarting must not restore this text later.
          takeFeedbackTextSavedForRestart()
          onClose()
        }
      }}
    >
      <DialogContent
        size="confirm"
        initialFocus="cancel"
        onKeyDownCapture={(event) => {
          if (suppressInitialFocusRing && FOCUS_RING_REVEAL_KEYS.has(event.key)) {
            setSuppressInitialFocusRing(false)
          }
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocusTo?.focus()
        }}
      >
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
              'New version {{version}} is out and may already fix this.',
              { version: shownVersion }
            )}
          </DialogDescription>
        </DialogHeader>
        {!update ? (
          <DialogError>
            {t(
              'auto.components.sidebar.SidebarFeedbackDialog.updateFirstStopped',
              "The update didn't finish."
            )}
          </DialogError>
        ) : null}
        {restartAhead && textSaved ? (
          <p className="text-[13px] text-muted-foreground">
            {t(
              'auto.components.sidebar.SidebarFeedbackDialog.updateFirstTextKept',
              'Your text will be back the next time you send feedback.'
            )}
          </p>
        ) : null}
        {restartAhead && hasImages ? (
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
          <DialogCancel
            className={
              suppressInitialFocusRing
                ? 'focus-visible:border-border focus-visible:ring-0 dark:focus-visible:border-input [&:focus-visible:not(:hover)]:outline-none!'
                : undefined
            }
            onBlur={suppressInitialFocusRing ? () => setSuppressInitialFocusRing(false) : undefined}
          >
            {t('auto.components.sidebar.SidebarFeedbackDialog.8bf619e4cf', 'Cancel')}
          </DialogCancel>
          {primaryButton}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
