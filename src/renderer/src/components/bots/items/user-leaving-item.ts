import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

const ITEM_PANEL_COLUMN = '[data-right-sidebar-panel-column]'

function isOnItemPanel(): boolean {
  const { rightSidebarEffectiveTab, rightSidebarTab } = useAppStore.getState()
  return (rightSidebarEffectiveTab ?? rightSidebarTab) === 'bot-activity'
}

/** Calls `onLeave` once, when the user works outside the panel an item shows in or puts that panel
 *  away. Real input only: a composer takes focus by itself as its Home opens. */
export function watchUserLeavingItem(onLeave: () => void): () => void {
  const stop = (): void => {
    window.removeEventListener('pointerdown', onInput, true)
    window.removeEventListener('keydown', onInput, true)
    unsubscribe()
  }
  const leave = (): void => {
    stop()
    onLeave()
  }
  const onInput = ({ type, target }: Event): void => {
    // With nothing focused, a key is one of the item's own reply keys.
    const answersItem = type === 'keydown' && target === document.body
    if (target instanceof Element && !answersItem && !target.closest(ITEM_PANEL_COLUMN)) {
      leave()
    }
  }
  // The mounted sidebar can still be switching to the panel as the item opens.
  let wasOnPanel = isOnItemPanel()
  const readPanel = (): void => {
    const onPanel = isOnItemPanel()
    if (!useAppStore.getState().rightSidebarOpen || (wasOnPanel && !onPanel)) {
      leave()
    }
    wasOnPanel ||= onPanel
  }
  const unsubscribe = subscribeAppStoreKeys(
    ['rightSidebarOpen', 'rightSidebarTab', 'rightSidebarEffectiveTab'],
    readPanel
  )
  window.addEventListener('pointerdown', onInput, true)
  window.addEventListener('keydown', onInput, true)
  return stop
}
