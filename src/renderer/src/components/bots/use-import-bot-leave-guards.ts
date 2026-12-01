import type { RefObject } from 'react'
import { useBotDialogLeaveGuards } from './use-bot-dialog-leave-guards'

/** Only a name typed over the pick's own counts as a draft that picking, the export toggle or leaving asks about. */
export function useImportBotLeaveGuards({
  actionInFlight,
  defaultName,
  typedName,
  otherDraft,
  close
}: {
  actionInFlight: RefObject<boolean>
  defaultName: string
  typedName: string | null
  otherDraft: boolean
  close: () => void
}): ReturnType<typeof useBotDialogLeaveGuards> {
  const hasTypedNameDraft = typedName !== null && typedName.trim() !== defaultName.trim()
  return useBotDialogLeaveGuards({
    createInFlight: actionInFlight,
    hasUnsavedManageHostsDraft: hasTypedNameDraft || otherDraft,
    hasUnsavedInDialogDraft: hasTypedNameDraft,
    close
  })
}
