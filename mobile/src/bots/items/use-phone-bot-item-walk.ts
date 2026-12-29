// Next and previous item on the item page, as the desktop's stepper walks: through the section the item
// was opened from, fixed at open. Stepping onto a Closed item not read yet reads the next page first; the
// current item stays up meanwhile. An item opened from elsewhere (a link, Needs you) has no walk.
import { useEffect, useRef, useState } from 'react'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'
import {
  botItemWalkExtend,
  botItemWalkIndex,
  botItemWalkStep,
  nextItemAfterAcceptedAnswer,
  type BotItemWalk,
  type NeedsYouFollowStatus
} from '../../../../src/shared/bots/items/bot-item-walk'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { afterNeedsYouAnswers } from './needs-you-held-answers'
import type { PhoneBotItems } from './use-phone-bot-items'

type Open = {
  /** The item the page opened on. */
  from: string
  uid: string
  walk: BotItemWalk
}

export type PhoneBotItemStepper = {
  /** 1-based. */
  index: number
  total: number
  canStep: (direction: 1 | -1) => boolean
  step: (direction: 1 | -1) => void
}

const NO_NEEDS_YOU: readonly string[] = []

export function usePhoneBotItemWalk({
  items: { loadMoreClosed, closedEnded },
  pager,
  showToast,
  opened,
  needsYouUids = NO_NEEDS_YOU
}: {
  /** The list the Items tab shows. */
  items: Pick<PhoneBotItems, 'loadMoreClosed' | 'closedEnded'>
  /** Pushes the item's page; a step keeps it and shows the next item in it. */
  pager: { open: (page: `item:${string}`) => void }
  showToast: (message: string) => void
  /** What the panel last opened on: a new open (a link to an item, or the list) starts with no walk. */
  opened: unknown
  /** Live Needs you order, or a read of it, used only when this item was opened with no walk. */
  needsYouUids?: readonly string[] | (() => readonly string[])
}) {
  const t = useMobileTranslation()
  const [open, setOpen] = useState<Open | null>(null)
  // The open a Closed page is being read for: a read that lands after another open is dropped.
  const [reading, setReading] = useState<Open | null>(null)
  const [lastOpened, setLastOpened] = useState(opened)
  if (lastOpened !== opened) {
    setLastOpened(opened)
    setOpen(null)
  }
  const shown = useRef(open)
  const needsYou = useRef(needsYouUids)
  const advanced = useRef(new Set<string>())
  needsYou.current = needsYouUids
  useEffect(() => {
    shown.current = open
  })

  const readFailed = () =>
    showToast(t('bots.items.readFailedClosedPage', 'Couldn’t read more closed items.'))

  const step = (current: Open, direction: 1 | -1): void => {
    const first = botItemWalkStep(current.walk, current.uid, direction)
    if (!first || reading === current) {
      return
    }
    if (first.kind === 'open') {
      setOpen({ ...current, uid: first.uid })
      return
    }
    // The next member is a Closed item the walk hasn't read: the host's next page has it. With no
    // page left the count was more than the host holds; otherwise the list is reading its pages again.
    if (!loadMoreClosed) {
      if (closedEnded) {
        setOpen({ ...current, walk: botItemWalkExtend(current.walk, [], true) })
      } else {
        readFailed()
      }
      return
    }
    setReading(current)
    loadMoreClosed()
      .then((page) => {
        const walk = botItemWalkExtend(current.walk, page.items, !page.more)
        const next = botItemWalkStep(walk, current.uid, direction)
        setOpen((now) =>
          now === current
            ? { ...current, walk, uid: next?.kind === 'open' ? next.uid : current.uid }
            : now
        )
      })
      .catch(() => {
        if (shown.current === current) {
          readFailed()
        }
      })
      .finally(() => setReading((now) => (now === current ? null : now)))
  }

  const advanceAfterAcceptedAnswer = (
    fromUid: string,
    commentId: string,
    statusOf: (uid: string) => NeedsYouFollowStatus
  ): void => {
    if (advanced.current.has(commentId)) {
      return
    }
    advanced.current.add(commentId)
    setOpen((now) => {
      if (now && now.uid !== fromUid) {
        return now
      }
      if (now) {
        const index = botItemWalkIndex(now.walk, fromUid)
        if (index === null) {
          return now
        }
        const following = now.walk.uids.slice(index + 1).map((uid) => ({
          uid,
          status: statusOf(uid)
        }))
        // Unloaded Closed rows sit after the known ones. Do not step past them.
        if (
          now.walk.uids.length < now.walk.total &&
          following.every((item) => item.status === 'other')
        ) {
          return now
        }
        const next = nextItemAfterAcceptedAnswer(true, following)
        return next ? { ...now, uid: next } : now
      }
      const source = needsYou.current
      const order = typeof source === 'function' ? source() : source
      const at = order.indexOf(fromUid)
      if (at < 0) {
        return now
      }
      const next = nextItemAfterAcceptedAnswer(
        true,
        order.slice(at + 1).map((uid) => ({ uid, status: statusOf(uid) }))
      )
      return next ? { from: fromUid, uid: next, walk: { uids: order, total: order.length } } : now
    })
  }

  return {
    /** After the host accepted `fromUid`'s answer, open the next item that still needs one. */
    advanceAfterAcceptedAnswer,
    /** Opens `item` from the list, with `walk` its section as it shows now; null: no walk. Its held
     *  Needs you answer goes first, so its page never asks it again. */
    open: ({ uid }: BotItem, walk: BotItemWalk | null) =>
      afterNeedsYouAnswers(() => {
        setOpen(walk ? { from: uid, uid, walk } : null)
        pager.open(`item:${uid}`)
      }),
    /** The item shown on the page opened on `from`, and its stepper; none without a walk. */
    shown: (from: string): { uid: string; stepper: PhoneBotItemStepper | null } => {
      if (open?.from !== from) {
        return { uid: from, stepper: null }
      }
      const index = botItemWalkIndex(open.walk, open.uid) ?? 0
      return {
        uid: open.uid,
        stepper: {
          index: index + 1,
          total: open.walk.total,
          canStep: (direction) =>
            reading !== open && botItemWalkStep(open.walk, open.uid, direction) !== null,
          step: (direction) => step(open, direction)
        }
      }
    }
  }
}
