import { useEffect } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { useAppStore } from '@/store'

const BOT_HOME_OVERVIEW_REQUEST = 'orca:bot-home-overview-request'

export function requestBotHomeOverview(): boolean {
  return !window.dispatchEvent(new Event(BOT_HOME_OVERVIEW_REQUEST, { cancelable: true }))
}

export function goBackToVisibleBotHome(): boolean {
  const { rightSidebarOpen, rightSidebarEffectiveTab } = useAppStore.getState()
  return (
    rightSidebarOpen &&
    rightSidebarEffectiveTab === 'bot-activity' &&
    !hasVisibleOverlay() &&
    requestBotHomeOverview()
  )
}

export function useBotHomeOverviewRequest(onBack: () => void): void {
  const back = useLatestHandler(onBack)
  useEffect(() => {
    const onRequest = (event: Event): void => {
      event.preventDefault()
      back()
    }
    window.addEventListener(BOT_HOME_OVERVIEW_REQUEST, onRequest)
    return () => window.removeEventListener(BOT_HOME_OVERVIEW_REQUEST, onRequest)
  }, [back])
}
