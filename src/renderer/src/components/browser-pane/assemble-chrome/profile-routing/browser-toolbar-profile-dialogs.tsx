import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'

export type BrowserToolbarProfileDialogsProps = {
  pendingSwitchProfileId: string | null | undefined
  onPendingSwitchChange: (open: boolean) => void
  onConfirmSwitch: () => void
  newProfileDialogOpen: boolean
  onNewProfileDialogOpenChange: (open: boolean) => void
  newProfileName: string
  onNewProfileNameChange: (value: string) => void
  isCreatingProfile: boolean
  onCreateProfile: () => void
  onCancelNewProfile: () => void
}

export function BrowserToolbarProfileDialogs({
  pendingSwitchProfileId,
  onPendingSwitchChange,
  onConfirmSwitch,
  newProfileDialogOpen,
  onNewProfileDialogOpenChange,
  newProfileName,
  onNewProfileNameChange,
  isCreatingProfile,
  onCreateProfile,
  onCancelNewProfile
}: BrowserToolbarProfileDialogsProps): React.JSX.Element {
  const t = useTranslate()
  const [attempted, setAttempted] = useSubmitAttempt(newProfileDialogOpen)
  const nameError = useFieldError(attempted && !newProfileName.trim())
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => newProfileName !== '')
  const profileNameLabel = t(
    'auto.components.browser.pane.BrowserToolbarMenu.64f448fb6e',
    'Profile name'
  )
  return (
    <>
      <Dialog
        open={pendingSwitchProfileId !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            onPendingSwitchChange(false)
          }
        }}
      >
        <DialogContent className="sm:max-w-sm" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle className="text-base">
              {t('auto.components.browser.pane.BrowserToolbarMenu.fe683eb3b4', 'Switch Profile')}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {t(
                'auto.components.browser.pane.BrowserToolbarMenu.a38f217b46',
                'Switching profiles will reload this page. Any unsaved form data will be lost.'
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => onPendingSwitchChange(false)}>
              {t('auto.components.browser.pane.BrowserToolbarMenu.429ef481f9', 'Cancel')}
            </Button>
            <Button size="sm" onClick={onConfirmSwitch}>
              {t('auto.components.browser.pane.BrowserToolbarMenu.58f2c81542', 'Switch')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={newProfileDialogOpen} onOpenChange={onNewProfileDialogOpenChange}>
        <DialogContent
          className="sm:max-w-sm"
          showCloseButton={false}
          onPointerDownOutside={guardOutsideDismiss}
          onInteractOutside={guardOutsideDismiss}
        >
          <DialogHeader>
            <DialogTitle className="text-base">
              {t(
                'auto.components.browser.pane.BrowserToolbarMenu.67e9b9fcd6',
                'New Browser Profile'
              )}
            </DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              setAttempted(true)
              if (newProfileName.trim() && !isCreatingProfile) {
                onCreateProfile()
              }
            }}
          >
            <Input
              aria-label={profileNameLabel}
              {...nameError.props}
              value={newProfileName}
              onChange={(e) => onNewProfileNameChange(e.target.value)}
              placeholder={profileNameLabel}
              autoFocus
              maxLength={50}
              className="mb-3"
            />
            {nameError.hint}
            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" onClick={onCancelNewProfile}>
                {t('auto.components.browser.pane.BrowserToolbarMenu.429ef481f9', 'Cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={isCreatingProfile}>
                {isCreatingProfile
                  ? t('auto.components.browser.pane.BrowserToolbarMenu.bf648471c5', 'Creating…')
                  : t('auto.components.browser.pane.BrowserToolbarMenu.569bce8eb1', 'Create')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
