import { toast } from 'sonner'
import type {
  SettingsSyncActionResult,
  SettingsSyncCategory,
  SettingsSyncStatus
} from '../../../../../shared/settings-sync/settings-sync-types'

export type SettingsSyncBusyAction =
  | 'enable'
  | 'cancel'
  | 'disable'
  | 'sync'
  | 'resolve'
  | 'undo'
  | 'restore'
  | 'clear'
  | null

export async function executeSyncAction(args: {
  action: Exclude<SettingsSyncBusyAction, null>
  invoke: () => Promise<SettingsSyncActionResult>
  mountedRef: { current: boolean }
  setBusyAction: (action: SettingsSyncBusyAction) => void
  applyAuthoritativeStatus: (status: SettingsSyncStatus) => void
}): Promise<{ result: SettingsSyncActionResult | null; thrown: boolean }> {
  args.setBusyAction(args.action)
  try {
    const result = await args.invoke()
    if (!args.mountedRef.current) {
      return { result: null, thrown: false }
    }
    args.applyAuthoritativeStatus(result.status)
    return { result, thrown: false }
  } catch {
    return { result: null, thrown: args.mountedRef.current }
  } finally {
    if (args.mountedRef.current) {
      args.setBusyAction(null)
    }
  }
}

export async function executeCategoryToggle(args: {
  category: SettingsSyncCategory
  nextValue: boolean
  invoke: (
    patch: Partial<Record<SettingsSyncCategory, boolean>>
  ) => Promise<SettingsSyncActionResult>
  mountedRef: { current: boolean }
  setPendingCategory: (category: SettingsSyncCategory | null) => void
  applyAuthoritativeStatus: (status: SettingsSyncStatus) => void
  fallbackError: string
}): Promise<void> {
  args.setPendingCategory(args.category)
  try {
    const result = await args.invoke({ [args.category]: args.nextValue })
    if (args.mountedRef.current) {
      args.applyAuthoritativeStatus(result.status)
      if (!result.ok) {
        toast.error(result.error ?? args.fallbackError)
      }
    }
  } catch {
    if (args.mountedRef.current) {
      toast.error(args.fallbackError)
    }
  } finally {
    if (args.mountedRef.current) {
      args.setPendingCategory(null)
    }
  }
}
