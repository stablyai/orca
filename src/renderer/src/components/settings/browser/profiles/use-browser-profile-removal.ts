import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import { appStoreActions } from '@/store/actions'
import type { BrowserImportDestinationRoute } from '@/lib/browser/cookies/browser-data-import-model'

export function useBrowserProfileRemoval(
  profileId: string,
  label: string,
  destinationRoute: BrowserImportDestinationRoute
) {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const [removing, setRemoving] = useState(false)
  const removeLabel = t(
    'auto.components.settings.BrowserProfileRow.removeProfile',
    'Remove profile'
  )

  const confirmRemoval = async (): Promise<void> => {
    const remote = destinationRoute.kind === 'remote-runtime' ? destinationRoute : null
    const target = remote
      ? captureRuntimeTargetPairing({ kind: 'environment', environmentId: remote.environmentId })
      : null
    const accepted = await confirm({
      title: remote
        ? t('browser.profileRemoval.confirmTitle', 'Remove profile "{{profile}}" from {{host}}?', {
            profile: label,
            host: remote.hostLabel
          })
        : t(
            'browser.profileRemoval.confirmTitleLocal',
            'Remove profile "{{profile}}" from this computer?',
            { profile: label }
          ),
      description: t(
        'browser.profileRemoval.confirmDescription',
        'You’ll lose this profile’s sign-ins, saved passwords and site permissions. Open tabs that use it may stop working. This can’t be undone.'
      ),
      confirmLabel: removeLabel,
      confirmVariant: 'destructive',
      ignoresOpeningGesture: 'buttons'
    })
    if (!accepted) {
      return
    }
    if (target && !target.isCurrent()) {
      toast.error(
        t(
          'browser.profileRemoval.pairingChanged',
          'The server pairing changed. No profile was removed.'
        )
      )
    } else if (await appStoreActions.deleteBrowserSessionProfile(profileId, target)) {
      toast.success(
        t(
          'auto.components.settings.BrowserProfileRow.8e636cae25',
          'Profile "{{value0}}" removed.',
          { value0: label }
        )
      )
    } else {
      toast.error(
        t(
          'auto.components.settings.BrowserProfileRow.removeFailed',
          'Could not remove profile "{{value0}}".',
          { value0: label }
        )
      )
    }
  }

  const removeProfile = (): Promise<void> => {
    setRemoving(true)
    return confirmRemoval().finally(() => setRemoving(false))
  }

  return { removing, removeLabel, removeProfile }
}
