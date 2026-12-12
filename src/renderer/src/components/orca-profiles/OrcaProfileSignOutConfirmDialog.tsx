import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'

export function OrcaProfileSignOutConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  signingOut,
  returnFocusTo
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
  signingOut: boolean
  /**
   * Where focus goes when the dialog closes, for a dialog opened from a menu row rather than its own trigger. Resolved
   * at close time, so the caller can fall back when its own button has gone.
   */
  returnFocusTo?: () => HTMLElement | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && signingOut) {
          return
        }
        onOpenChange(nextOpen)
      }}
    >
      <DialogContent
        size="confirm"
        busy={signingOut}
        onCloseAutoFocus={
          returnFocusTo
            ? (event) => {
                event.preventDefault()
                // Radix runs this a tick after the dialog has gone. If focus was moved somewhere on purpose in
                // between, that newer owner keeps it; only focus left on nothing is handed back.
                const active = document.activeElement
                if (
                  active instanceof HTMLElement &&
                  active !== document.body &&
                  active.isConnected
                ) {
                  return
                }
                returnFocusTo()?.focus({ preventScroll: true })
              }
            : undefined
        }
      >
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.orca.profiles.signout.confirm.title', 'Sign out of Orca?')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.orca.profiles.signout.confirm.description',
              "Artifacts, Orca Relay, and Settings Sync will be unavailable until you sign in again. Your local projects, worktrees, and settings won't be affected."
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogFooter>
          <DialogCancel>
            {t('auto.components.orca.profiles.signout.confirm.cancel', 'Cancel')}
          </DialogCancel>
          <Button size="sm" onClick={onConfirm} disabled={signingOut}>
            {signingOut ? <LoadingSpinner className="size-4" /> : null}
            {t('auto.components.orca.profiles.signout.confirm.action', 'Sign out')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
