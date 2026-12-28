import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { useAppStoreFields } from '@/store/use-app-store-keys'

/** The start page is what the user is on, so no row counts as the one in front. */
export function useStartPageFocused(): boolean {
  return useAppStoreFields(['activeView', 'startPages'], selectStartPageShown)
}
