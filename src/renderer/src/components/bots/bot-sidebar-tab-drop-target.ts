import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import {
  BOT_SIDEBAR_TAB_MAX_MEMBERS,
  setBotSidebarTabMembership
} from '../../../../shared/bots/bot-sidebar-tabs'

const TAB_DROP_ATTR = 'data-bot-sidebar-tab-drop-id'
const TAB_TRACK_SELECTOR = '[data-bot-sidebar-tabs-track]'

/** Resolves the custom tab visibly containing the pointer, excluding tabs clipped behind scroll edges. */
export function findTabDropTarget(clientX: number, clientY: number): string | null {
  const candidates = document.querySelectorAll<HTMLElement>(`[${TAB_DROP_ATTR}]`)
  for (const el of candidates) {
    const rect = el.getBoundingClientRect()
    const trackRect = el.closest<HTMLElement>(TAB_TRACK_SELECTOR)?.getBoundingClientRect()
    const left = trackRect ? Math.max(rect.left, trackRect.left) : rect.left
    const right = trackRect ? Math.min(rect.right, trackRect.right) : rect.right
    const top = trackRect ? Math.max(rect.top, trackRect.top) : rect.top
    const bottom = trackRect ? Math.min(rect.bottom, trackRect.bottom) : rect.bottom
    if (
      right > left &&
      bottom > top &&
      clientX >= left &&
      clientX <= right &&
      clientY >= top &&
      clientY <= bottom
    ) {
      return el.getAttribute(TAB_DROP_ATTR)
    }
  }
  return null
}

export function isInteractiveDragTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false
  }
  return target.closest('button, input, textarea, a, [contenteditable]') !== null
}

/** Adds an entry to a custom tab on drop, reporting duplicate or full-capacity states accurately. */
export function assignEntryToBotSidebarTab(
  entryId: string,
  tabId: string,
  entryName: string | null
): void {
  const { botSidebarTabs } = useAppStore.getState()
  const tab = botSidebarTabs.tabs.find((candidate) => candidate.id === tabId)
  if (!tab) {
    return
  }
  const displayName = entryName || translate('bots.tabs.entryFallback', 'Bot')
  if (tab.entryKeys.includes(entryId)) {
    toast.info(
      translate('bots.tabs.alreadyInTab', '{{name}} is already in “{{tab}}”.', {
        name: displayName,
        tab: tab.name
      })
    )
    return
  }
  if (tab.entryKeys.length >= BOT_SIDEBAR_TAB_MAX_MEMBERS) {
    toast.error(
      translate('bots.tabs.tabFull', '“{{tab}}” is full (max {{max}} items).', {
        tab: tab.name,
        max: BOT_SIDEBAR_TAB_MAX_MEMBERS
      })
    )
    return
  }
  let added = false
  appStoreActions.setBotSidebarTabs((current) => {
    const next = setBotSidebarTabMembership(current, tabId, entryId, true)
    if (next !== current) {
      added = true
    }
    return next
  })
  if (!added) {
    return
  }
  toast.success(
    translate('bots.tabs.addedToTab', 'Added {{name}} to “{{tab}}”.', {
      name: displayName,
      tab: tab.name
    }),
    {
      action: {
        label: translate('bots.tabs.undo', 'Undo'),
        onClick: () =>
          appStoreActions.setBotSidebarTabs((current) =>
            setBotSidebarTabMembership(current, tabId, entryId, false)
          )
      }
    }
  )
}
