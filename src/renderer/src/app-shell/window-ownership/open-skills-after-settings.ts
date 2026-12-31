import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

// Cold-start requests can arrive before the profile's availability is known.
export function openSkillsAfterSettings(unsubs: (() => void)[], open: () => void): void {
  if (useAppStore.getState().settings) {
    open()
    return
  }
  const unsubscribe = subscribeAppStoreKeys(['settings'], () => {
    if (useAppStore.getState().settings) {
      unsubscribe()
      open()
    }
  })
  unsubs.push(unsubscribe)
}
