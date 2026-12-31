import { useSubmitAttempt, useFieldError } from '@/components/ui/field-error'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../../../ui/dialog'
import { appStoreActions } from '@/store/actions'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'

type BrowserNewProfileDialogProps = {
  hostId: ExecutionHostId | null
  onClose: () => void
}

export function BrowserNewProfileDialog({
  hostId,
  onClose
}: BrowserNewProfileDialogProps): React.JSX.Element {
  const t = useTranslate()
  const open = hostId !== null
  const [attempted, setAttempted] = useSubmitAttempt(open)
  const profileNameLabel = t('auto.components.settings.BrowserPane.7d4c0a2aa4', 'Profile name')
  const mountedRef = useMountedRef()
  const session = useRef(0)
  const [newProfileName, setNewProfileName] = useState('')
  const nameError = useFieldError(attempted && !newProfileName.trim())
  const [isCreatingProfile, setIsCreatingProfile] = useState(false)
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => newProfileName !== '')

  const handleClose = (): void => {
    session.current += 1
    onClose()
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
      <DialogContent
        className="sm:max-w-sm"
        showCloseButton={false}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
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
            if (!hostId || !trimmed || isCreatingProfile) {
              return
            }
            const submittingSession = session.current
            setIsCreatingProfile(true)
            try {
              const profile = await appStoreActions.createBrowserSessionProfile(
                'isolated',
                trimmed,
                hostId
              )
              if (!mountedRef.current) {
                return
              }
              if (profile) {
                if (session.current === submittingSession) {
                  handleClose()
                }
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
