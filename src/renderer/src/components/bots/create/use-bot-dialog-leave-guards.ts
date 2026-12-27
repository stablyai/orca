import type { RefObject } from 'react'
import {
  useConfirmDiscardDraftAction,
  useManageHostsSettingsAction
} from '@/components/new-workspace/type-ahead/manage-settings-navigation'

/** Shared mid-create and unsaved-draft guards for NewBotDialog and ImportBotDialog navigation. */
export function useBotDialogLeaveGuards({
  createInFlight,
  hasUnsavedManageHostsDraft,
  hasUnsavedInDialogDraft,
  close
}: {
  createInFlight: RefObject<boolean>
  hasUnsavedManageHostsDraft: boolean
  hasUnsavedInDialogDraft: boolean
  close: () => void
}): {
  handleManageHosts: () => void
  confirmIfIdle: (action: () => void) => void
  leaveDialog: (afterClose: () => void) => void
} {
  const closeIfIdle = (): boolean => {
    if (createInFlight.current) {
      return false
    }
    close()
    return true
  }
  const confirmDiscard = useConfirmDiscardDraftAction(hasUnsavedInDialogDraft)
  const openManageHosts = useManageHostsSettingsAction(hasUnsavedManageHostsDraft, closeIfIdle)
  const handleManageHosts = (): void => {
    if (!createInFlight.current) {
      openManageHosts()
    }
  }
  const confirmIfIdle = (action: () => void): void => {
    if (createInFlight.current) {
      return
    }
    confirmDiscard(() => {
      if (!createInFlight.current) {
        action()
      }
    })
  }
  const leaveDialog = (afterClose: () => void): void =>
    confirmIfIdle(() => {
      if (closeIfIdle()) {
        afterClose()
      }
    })
  return { handleManageHosts, confirmIfIdle, leaveDialog }
}
