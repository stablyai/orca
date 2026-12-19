import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../../../ui/dialog'
import { useAppStore } from '../../../../store/index'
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
  const nameError = useFieldError(attempted && !newProfileName.trim())
  const [isCreatingProfile, setIsCreatingProfile] = useState(false)

  const handleClose = (): void => {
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
            setIsCreatingProfile(true)
            try {
              const profile = await useAppStore
                .getState()
                .createBrowserSessionProfile('isolated', trimmed)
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
                toast.error(
                  t('auto.components.settings.BrowserPane.612f7f6861', 'Failed to create profile.')
                )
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
            onChange={(e) => setNewProfileName(e.target.value)}
            placeholder={profileNameLabel}
            autoFocus
            maxLength={50}
            className="mb-3"
          />
          {nameError.hint}
          <DialogFooter>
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
