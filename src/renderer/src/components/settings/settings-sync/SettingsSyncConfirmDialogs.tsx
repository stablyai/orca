import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { useDelayedFlag } from './use-settings-sync-pane-state'

export function SettingsSyncConfirmDialogs({
  confirmUndoOpen,
  onUndoOpenChange,
  undoBusy,
  undoError,
  onConfirmUndo,
  confirmClearOpen,
  onClearOpenChange,
  clearBusy,
  clearError,
  onConfirmClear
}: {
  confirmUndoOpen: boolean
  onUndoOpenChange: (open: boolean) => void
  undoBusy: boolean
  undoError: string | null
  onConfirmUndo: () => void
  confirmClearOpen: boolean
  onClearOpenChange: (open: boolean) => void
  clearBusy: boolean
  clearError: string | null
  onConfirmClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const showUndoSpinner = useDelayedFlag(undoBusy)
  const showClearSpinner = useDelayedFlag(clearBusy)

  return (
    <>
      <Dialog
        open={confirmUndoOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && undoBusy) {
            return
          }
          onUndoOpenChange(nextOpen)
        }}
      >
        <DialogContent size="confirm" initialFocus="cancel" busy={undoBusy}>
          <DialogHeader>
            <DialogTitle>
              {t('settings.settingsSync.undoConfirmTitle', 'Restore previous settings?')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'settings.settingsSync.undoConfirmDescription',
                'This restores the portable settings saved before the last cloud sync and pauses sync on this computer so they are not overwritten.'
              )}
            </DialogDescription>
          </DialogHeader>
          {undoError ? <DialogError>{undoError}</DialogError> : null}
          <DialogFooter>
            <DialogCancel />
            <Button type="button" size="sm" disabled={undoBusy} onClick={onConfirmUndo}>
              {showUndoSpinner ? <LoadingSpinner className="size-3.5" /> : null}
              {t('settings.settingsSync.undoConfirmAction', 'Restore & pause sync')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={confirmClearOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && clearBusy) {
            return
          }
          onClearOpenChange(nextOpen)
        }}
      >
        <DialogContent size="confirm" initialFocus="cancel" busy={clearBusy}>
          <DialogHeader>
            <DialogTitle>
              {t('settings.settingsSync.clearConfirmTitle', 'Delete synced cloud settings?')}
            </DialogTitle>
            <DialogDescription>
              {t(
                'settings.settingsSync.clearConfirmDescription',
                'This permanently removes your synced settings and revision history from Orca Cloud and turns off sync on this and your other computers. Every computer keeps its local settings untouched.'
              )}
            </DialogDescription>
          </DialogHeader>
          {clearError ? <DialogError>{clearError}</DialogError> : null}
          <DialogFooter>
            <DialogCancel />
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={clearBusy}
              onClick={onConfirmClear}
            >
              {showClearSpinner ? <LoadingSpinner className="size-3.5" /> : null}
              {t('settings.settingsSync.clearConfirmAction', 'Delete cloud copy')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
