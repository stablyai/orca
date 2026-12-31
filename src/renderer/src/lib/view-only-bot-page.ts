// Which view-only bot's page covers the main area. A view only, as a pending shared open's is: no
// worktree, no tabs, nothing kept. Going anywhere else ends it.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import { createListenerSet } from '#shared/collections/listener-set'
import { onWorkspaceActivation } from './workspace/activation/workspace-activation-signal'

let open: Bot | null = null
let stop: (() => void) | null = null
const listeners = createListenerSet()

function endViewOnlyBotPage(): void {
  stop?.()
  stop = null
  if (open) {
    open = null
    listeners.notify()
  }
}

function readPlace() {
  const state = useAppStore.getState()
  return {
    view: state.activeView,
    worktreeId: state.activeWorktreeId,
    groups: state.groupsByWorktree,
    frontTabId: selectFrontTab(state)?.id
  }
}
type Place = ReturnType<typeof readPlace>

/** A tab opened or picked under the page, as by a shortcut, is somewhere else to go too. */
function wentElsewhere(place: Place, before: Place): boolean {
  return (
    place.view !== before.view ||
    place.worktreeId !== before.worktreeId ||
    (place.groups !== before.groups && place.frontTabId !== before.frontTabId)
  )
}

/** Opens `bot`'s page: the only thing a view-only person can open of it. */
export function openViewOnlyBotPage(bot: Bot): void {
  endViewOnlyBotPage()
  open = bot
  const stopActivation = onWorkspaceActivation(endViewOnlyBotPage)
  let place = readPlace()
  const stopStore = subscribeAppStoreKeys(
    // Every field `readPlace` reads, those of `selectFrontTab` included.
    [
      'activeView',
      'activeWorktreeId',
      'activeWorkspaceKey',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    () => {
      const before = place
      place = readPlace()
      if (wentElsewhere(place, before)) {
        endViewOnlyBotPage()
      }
    }
  )
  stop = () => {
    stopActivation()
    stopStore()
  }
  listeners.notify()
}

const readOpen = (): Bot | null => open

/** The bot whose page is open, as its row was when it opened; null for none. */
export function useViewOnlyBotPage(): Bot | null {
  return useSyncExternalStore(listeners.subscribe, readOpen, readOpen)
}
