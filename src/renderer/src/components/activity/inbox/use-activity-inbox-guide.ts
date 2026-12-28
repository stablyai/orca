import type { RefObject } from 'react'
import type { ActivityInboxView } from '#shared/agent-status/presentation/agents-view-thread-filters'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'

/** Orca's own message in Activity: shown until closed, and again from the "?" beside Messages. */
export function useActivityInboxGuide({
  view,
  filtersApplied,
  hasRows,
  scrollRef,
  clearSearch
}: {
  view: ActivityInboxView
  filtersApplied: boolean
  hasRows: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  clearSearch: () => void
}): {
  shown: boolean
  /** It already says what appears here, so an empty Messages needs no other text. */
  replacesEmpty: boolean
  show: (() => void) | undefined
  close: () => void
} {
  const hidden = useAppStoreKey('activityGuideHidden')
  const shown = !hidden && view !== 'chats' && !filtersApplied
  const show = (): void => {
    appStoreActions.setActivityGuideHidden(false)
    clearSearch()
    scrollRef.current?.scrollTo({ top: 0 })
  }
  const close = (): void => {
    appStoreActions.setActivityGuideHidden(true)
    // Its close button goes with it: keep focus in Activity.
    scrollRef.current?.focus({ preventScroll: true })
  }
  return {
    shown,
    replacesEmpty: shown && view === 'messages' && !hasRows,
    show: view === 'messages' ? show : undefined,
    close
  }
}
