// Which view-only bot's page covers the main area. A view only, as a pending shared open's is: no
// worktree, no tabs, nothing kept. Going anywhere else ends it.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { rememberStartPageOpener } from '@/store/slices/ui/start-page-opener'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import { createListenerSet } from '#shared/collections/listener-set'
import { selectGroupIdBehindStartPage } from './workspace/creation/worktree-creation-surface'
import {
  onPageChosen,
  onWorkspaceActivation
} from './workspace/activation/workspace-activation-signal'

let open: Bot | null = null
let stop: (() => void) | null = null
let leftKeyboard = false
const listeners = createListenerSet()

function endViewOnlyBotPage(leavesKeyboard = false): void {
  stop?.()
  stop = null
  if (open) {
    open = null
    leftKeyboard = leavesKeyboard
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

function isNewFrontTab({ worktreeId, frontTabId }: Place, atOpening: Place): boolean {
  return (
    worktreeId !== null &&
    frontTabId !== undefined &&
    !atOpening.groups[worktreeId]?.some(({ tabOrder }) => tabOrder.includes(frontTabId))
  )
}

/** Opens `bot`'s page: the only thing a view-only person can open of it. */
export function openViewOnlyBotPage(bot: Bot): void {
  endViewOnlyBotPage()
  // Closing the page returns the keyboard as leaving the start page does; an earlier visit's opener is not this one's.
  rememberStartPageOpener(selectStartPageShown(useAppStore.getState()))
  open = bot
  // Null is the floating panel or a creation, which focuses its own field.
  const stopActivation = onWorkspaceActivation((key) => endViewOnlyBotPage(key === null))
  const stopPages = onPageChosen(() => endViewOnlyBotPage())
  const atOpening = readPlace()
  let place = atOpening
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
        // A start page hidden under this one cannot see the new tab it should make way for.
        if (
          isNewFrontTab(place, atOpening) &&
          selectGroupIdBehindStartPage(useAppStore.getState()) !== null
        ) {
          appStoreActions.leaveStartPage()
        }
        endViewOnlyBotPage()
      }
    }
  )
  stop = () => {
    stopActivation()
    stopPages()
    stopStore()
  }
  listeners.notify()
}

const readOpen = (): Bot | null => open

/** While it is, the workspace is out of sight, as on Tasks, though `activeView` does not say so. */
export const isViewOnlyBotPageOpen = (): boolean => open !== null

/** Whether what closed the last page takes the keyboard itself. */
export const viewOnlyBotPageLeftKeyboard = (): boolean => leftKeyboard

/** The bot whose page is open, as its row was when it opened; null for none. */
export function useViewOnlyBotPage(): Bot | null {
  return useSyncExternalStore(listeners.subscribe, readOpen, readOpen)
}
