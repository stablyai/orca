import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import {
  getSetAsideButtonLabel,
  getSetAsideNeededLabel
} from '@/components/wsl-host-set-aside/wsl-host-set-aside-copy'
import { openWslHostSetAsideDialog, selectWslHostToSetAside } from './wsl-host-set-aside'

/** A failed connect that an earlier server's leftover files explain says so; false for any other. */
export function toastSetAsideOffer(environmentId: string): boolean {
  const distro = selectWslHostToSetAside(useAppStore.getState(), environmentId)
  if (distro === null) {
    return false
  }
  toast.error(getSetAsideNeededLabel(distro), {
    action: {
      label: getSetAsideButtonLabel(),
      onClick: () => openWslHostSetAsideDialog({ environmentId, distro })
    }
  })
  return true
}
