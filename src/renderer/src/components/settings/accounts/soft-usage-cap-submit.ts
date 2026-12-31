import { errorMessage } from '#shared/errors/error-message'
import type { AccountSoftUsageCap } from '#shared/settings/soft-usage-caps'

export async function submitSoftUsageCapChange(args: {
  cap: AccountSoftUsageCap | null
  saveUnavailable: boolean
  unavailableMessage: string
  fallbackErrorMessage: string
  isCurrent?: () => boolean
  isSaving: () => boolean
  setSaving: (saving: boolean) => void
  setSaveError: (message: string | null) => void
  onSave: (cap: AccountSoftUsageCap | null) => Promise<void>
  onClose: () => void
}): Promise<boolean> {
  if (args.isSaving()) {
    return false
  }
  if (args.saveUnavailable) {
    args.setSaveError(args.unavailableMessage)
    return false
  }
  args.setSaving(true)
  args.setSaveError(null)
  try {
    await args.onSave(args.cap)
    if (args.isCurrent && !args.isCurrent()) {
      return false
    }
    args.setSaving(false)
    args.onClose()
    return true
  } catch (error) {
    if (args.isCurrent && !args.isCurrent()) {
      return false
    }
    args.setSaving(false)
    args.setSaveError(errorMessage(error) || args.fallbackErrorMessage)
    return false
  }
}
