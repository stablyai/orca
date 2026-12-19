import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../../../ui/dialog'
import { appStoreActions } from '@/store/actions'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'

type BrowserNewProfileDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function BrowserNewProfileDialog({
  open,
  onOpenChange
}: BrowserNewProfileDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [attempted, setAttempted] = useSubmitAttempt(open)
  const profileNameLabel = t('auto.components.settings.BrowserPane.7d4c0a2aa4', 'Profile name')
  const mountedRef = useMountedRef()
  const [newProfileName, setNewProfileName] = useState('')
  const [createFailed, setCreateFailed] = useState(false)
  const nameError = useFieldError(
    attempted && createFailed
      ? t('auto.components.settings.BrowserPane.612f7f6861', 'Failed to create profile.')
      : attempted && !newProfileName.trim(),
    'mt-1.5 text-xs text-destructive'
  )
  const [isCreatingProfile, setIsCreatingProfile] = useState(false)

  const handleClose = (): void => {
    setCreateFailed(false)
    onOpenChange(false)
    setNewProfileName('')
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleClose()
        }
      }}
    >
      <DialogContent className="sm:max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="text-base">
            {t('auto.components.settings.BrowserPane.f36182ff2f', 'New browser profile')}
          </DialogTitle>
        </DialogHeader>
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            const trimmed = newProfileName.trim()
            setAttempted(true)
            if (!trimmed || isCreatingProfile) {
              return
            }
            setCreateFailed(false)
            setIsCreatingProfile(true)
            try {
              const profile = await appStoreActions.createBrowserSessionProfile('isolated', trimmed)
              if (!mountedRef.current) {
                return
              }
              if (profile) {
                handleClose()
                toast.success(
                  t(
                    'auto.components.settings.BrowserPane.8f22b7580d',
                    'Profile "{{value0}}" created.',
                    { value0: profile.label }
                  )
                )
              } else {
                setCreateFailed(true)
              }
            } finally {
              if (mountedRef.current) {
                setIsCreatingProfile(false)
              }
            }
          }}
        >
          <Input
            aria-label={profileNameLabel}
            {...nameError.props}
            value={newProfileName}
            disabled={isCreatingProfile}
            onChange={(e) => {
              setCreateFailed(false)
              setNewProfileName(e.target.value)
            }}
            placeholder={profileNameLabel}
            autoFocus
            maxLength={50}
          />
          {nameError.hint}
          <DialogFooter className="mt-3">
            <Button type="button" variant="outline" size="sm" onClick={handleClose}>
              {t('auto.components.settings.BrowserPane.81ff774667', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={isCreatingProfile}>
              {isCreatingProfile
                ? t('auto.components.settings.BrowserPane.7b649a578a', 'Creating…')
                : t('auto.components.settings.BrowserPane.64898ecdab', 'Create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
