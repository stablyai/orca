import type { RefObject } from 'react'
import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const GUIDE_VIEWS: ReadonlySet<ActivityInboxView> = new Set(['all', 'messages'])

export function useActivityInboxGuide({
  view,
  searchQuery,
  setSearchQuery,
  scrollRef
}: {
  view: ActivityInboxView
  searchQuery: string
  setSearchQuery: (query: string) => void
  scrollRef: RefObject<HTMLDivElement | null>
}): { available: boolean; shown: boolean; show: () => void; close: () => void } {
  const ready = useAppStoreKey('persistedUIReady')
  const hidden = useAppStoreKey('activityGuideHidden')
  const available = ready && GUIDE_VIEWS.has(view)
  return {
    available,
    shown: available && !hidden && searchQuery.trim().length === 0,
    show: () => {
      appStoreActions.setActivityGuideHidden(false)
      setSearchQuery('')
      scrollRef.current?.scrollTo({ top: 0 })
    },
    close: () => {
      appStoreActions.setActivityGuideHidden(true)
      scrollRef.current?.focus({ preventScroll: true })
    }
  }
}
