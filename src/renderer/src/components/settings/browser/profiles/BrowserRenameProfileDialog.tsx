import { useState } from 'react'
import { toast } from 'sonner'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { appStoreActions } from '@/store/actions'

type BrowserRenameProfileDialogProps = {
  profile: BrowserSessionProfile
  hostId: ExecutionHostId
  onClose: () => void
}

/** Mount only while open, so each opening starts from the saved name. */
export function BrowserRenameProfileDialog({
  profile,
  hostId,
  onClose
}: BrowserRenameProfileDialogProps): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState(profile.label)
  const [saving, setSaving] = useState(false)
  const nameError = useRequiredField(name)
  const mountedRef = useMountedRef()
  const nameLabel = t('auto.components.settings.BrowserPane.7d4c0a2aa4', 'Profile name')
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => name !== profile.label)

  const save = async (): Promise<void> => {
    const label = name.trim()
    if (!nameError.validate() || saving) {
      return
    }
    if (label === profile.label) {
      onClose()
      return
    }
    setSaving(true)
    const renamed = await appStoreActions.renameBrowserSessionProfile(profile.id, label, hostId)
    setSaving(false)
    if (!renamed) {
      toast.error(
        t('settings.browser.profiles.renameFailed', 'Could not rename profile "{{name}}".', {
          name: profile.label
        })
      )
    } else if (mountedRef.current) {
      // The dialog may have been closed and opened again while this was saving.
      onClose()
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="sm:max-w-sm"
        showCloseButton={false}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <DialogHeader>
          <DialogTitle>
            {t('settings.browser.profiles.renameTitle', 'Rename browser profile')}
          </DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <Input
            aria-label={nameLabel}
            {...nameError.props}
            value={name}
            onChange={(event) => setName(event.target.value)}
            onFocus={(event) => event.target.select()}
            placeholder={nameLabel}
            autoFocus
            maxLength={50}
            readOnly={saving}
            className="mb-3"
          />
          {nameError.hint}
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {t('auto.components.settings.BrowserPane.81ff774667', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {t('settings.browser.profiles.rename', 'Rename')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
