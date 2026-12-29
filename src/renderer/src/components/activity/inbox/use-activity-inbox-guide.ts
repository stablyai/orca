import type { RefObject } from 'react'
import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const GUIDE_VIEWS: ReadonlySet<ActivityInboxView> = new Set(['all', 'messages'])

export function useActivityInboxGuide({
  view,
  searchQuery,
  setSearchQuery,
  scrollRef,
  hasRows
}: {
  view: ActivityInboxView
  searchQuery: string
  setSearchQuery: (query: string) => void
  scrollRef: RefObject<HTMLDivElement | null>
  hasRows: boolean
}): {
  available: boolean
  shown: boolean
  coversEmpty: boolean
  show: () => void
  close: () => void
} {
  const ready = useAppStoreKey('persistedUIReady')
  const hidden = useAppStoreKey('activityGuideHidden')
  const available = ready && GUIDE_VIEWS.has(view)
  const shown = available && !hidden && searchQuery.trim().length === 0
  return {
    available,
    shown,
    coversEmpty: shown && !hasRows,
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
