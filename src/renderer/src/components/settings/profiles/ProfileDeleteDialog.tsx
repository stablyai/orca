import React, { useState } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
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
import type { OrcaProfileSummary } from '../../../../../shared/orca-profiles/orca-profiles'

export function ProfileDeleteDialog({
  profile,
  onClose
}: {
  profile: OrcaProfileSummary | null
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  // The name stays in the title while the dialog closes.
  const [shown, setShown] = useState(profile)
  if (profile && profile !== shown) {
    setShown(profile)
  }

  const confirm = async (): Promise<void> => {
    if (!profile) {
      return
    }
    setBusy(true)
    // A failure is reported by the store; either way the list is what it now is.
    await useAppStore.getState().deleteOrcaProfile(profile.id)
    setBusy(false)
    onClose()
  }

  return (
    <Dialog open={profile !== null} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="confirm" busy={busy} initialFocus="cancel">
        <DialogHeader>
          <DialogTitle>
            {t('orcaProfiles.manage.deleteTitle', 'Delete profile “{{name}}”?', {
              name: shown?.name ?? ''
            })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'orcaProfiles.manage.deleteDescription',
              'Orca deletes this profile’s project list, settings and in-app browser data from this computer. Project folders and worktrees stay on disk. This cannot be undone.'
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogWarning>
          {t(
            'orcaProfiles.manage.deleteTerminalsWarning',
            'Terminals still running in this profile are not stopped. Close them first.'
          )}
        </DialogWarning>
        <DialogFooter>
          <DialogCancel />
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => void confirm()}
          >
            {busy
              ? t('orcaProfiles.manage.deleting', 'Deleting…')
              : t('orcaProfiles.manage.deleteConfirm', 'Delete profile')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
