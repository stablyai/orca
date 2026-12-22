import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useConfirmationDialog } from '../dismiss/confirmation/confirmation-dialog-context'
import { getPairedMobileDevicesSnapshot } from './paired-mobile-devices'

const signedInPhone = (deviceId: string) =>
  getPairedMobileDevicesSnapshot().find((device) => device.deviceId === deviceId && device.signedIn)

/** Asks before a phone signed in to Orca is removed, since that signs it out everywhere. */
export function useConfirmPhoneRemoval(): (deviceId: string) => Promise<boolean> {
  const confirm = useConfirmationDialog()
  // A second click while the question is still opening asks nothing more.
  const asking = useRef(false)
  return useCallback(
    async (deviceId) => {
      const phone = signedInPhone(deviceId)
      if (!phone || asking.current) {
        return !phone
      }
      asking.current = true
      try {
        return await confirm({
          title: translate('auto.components.mobile.phoneRemoval.title', 'Remove {{deviceName}}?', {
            deviceName: phone.name
          }),
          description: translate(
            'auto.components.mobile.phoneRemoval.description',
            'It will be signed out of Orca and can’t open your computers anymore.'
          ),
          confirmLabel: translate('auto.components.mobile.phoneRemoval.remove', 'Remove'),
          confirmVariant: 'destructive'
        })
      } finally {
        asking.current = false
      }
    },
    [confirm]
  )
}

/** `stillSignedIn`: this computer cut it off, but Orca has yet to sign it out for the others. */
export function toastPhoneRemoved(removedText: string, stillSignedIn: boolean | undefined): void {
  if (!stillSignedIn) {
    toast.success(removedText)
    return
  }
  toast.success(
    translate('auto.components.mobile.phoneRemoval.removedHere', 'Removed from this computer'),
    {
      description: translate(
        'auto.components.mobile.phoneRemoval.stillSignedIn',
        'Orca couldn’t sign the phone out yet, so it can still open your other computers. Orca will keep trying.'
      )
    }
  )
}
