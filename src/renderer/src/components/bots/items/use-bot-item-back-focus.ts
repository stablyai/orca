// Back from an item: its pane goes, and with it the focus. The row Back returns to takes focus as it mounts
// or draws; until one does, or when no row can (every row filtered out or gone), the list's scroller holds it,
// so keys still reach the panel rather than the page.
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { BOT_ITEM_GROUP_IDS, type BotItemGroups } from '../../../../../shared/bots/bot-item-groups'
import { botItemWalkReturnRow, type BotItemWalk } from '../../../../../shared/bots/bot-item-walk'
import { BOT_ITEMS_SCROLLER_ATTR } from './bot-items-viewport'

type LeftItem = { uid: string; walk: BotItemWalk | null }

/** Back releases the walk's opening chats. Choose the return row once the current chats have landed. */
export function useBotItemReturnRow(groups: BotItemGroups, landed: boolean) {
  const [target, setTarget] = useState<LeftItem | string | null>(null)
  const pending = target !== null && typeof target !== 'string'
  if (pending && landed) {
    const listed = BOT_ITEM_GROUP_IDS.flatMap((id) => groups[id].map((item) => item.uid))
    setTarget(botItemWalkReturnRow(target.walk, target.uid, listed))
  }
  useLayoutEffect(() => {
    if (!pending) {
      return
    }
    const cancel = (event: Event): void => {
      if (
        event.type !== 'focusin' ||
        !(event.target instanceof Element && event.target.hasAttribute(BOT_ITEMS_SCROLLER_ATTR))
      ) {
        setTarget(null)
      }
    }
    const events = ['pointerdown', 'click', 'wheel', 'keydown', 'focusin']
    events.forEach((type) => document.addEventListener(type, cancel, true))
    return () => events.forEach((type) => document.removeEventListener(type, cancel, true))
  }, [pending])
  return { focusUid: pending ? null : target, pending, setTarget }
}

export function useBotItemBackFocus(
  paneShown: boolean,
  scroller: RefObject<HTMLElement | null>
): void {
  const wasShown = useRef(paneShown)
  useLayoutEffect(() => {
    const left = wasShown.current && !paneShown
    wasShown.current = paneShown
    const active = document.activeElement
    if (left && (active === null || active === document.body)) {
      scroller.current?.focus({ preventScroll: true })
    }
  }, [paneShown, scroller])
}
