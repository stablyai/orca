import { useAppStore } from '@/store'
import { registerSettingsLeaveGuard } from './settings-leave-guard'

export type UnsavedSettings = {
  /** Answers Settings' discard question and lets the approved continuation run. */
  answer: (discard: boolean) => Promise<void>
  /** Unregisters the draft's discard check and closes Settings. */
  close: () => void
}

/** Settings open with an unsaved draft: its discard question waits until the test answers it. */
export function openSettingsWithUnsavedDraft(): UnsavedSettings {
  let resolve: (discard: boolean) => void = () => {}
  const unregister = registerSettingsLeaveGuard(
    () =>
      new Promise<boolean>((r) => {
        resolve = r
      })
  )
  useAppStore.getState().openSettingsPage()
  return {
    answer: async (discard) => {
      // Navigation asks its discard question a microtask later.
      await Promise.resolve()
      resolve(discard)
      await Promise.resolve()
      await Promise.resolve()
    },
    close: () => {
      unregister()
      useAppStore.getState().closeSettingsPage()
    }
  }
}
