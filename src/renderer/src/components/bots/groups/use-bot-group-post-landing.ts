import { useEffect, useEffectEvent, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { consumeBotGroupPostTarget, useBotGroupPostTarget } from '@/lib/bot-group-post-target'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'

const LANDED_MS = 2_000
const SETTLE_MS = 150

/** The ring on the post landed on, inside the room column's sideways clip. */
const LANDED_CLASS =
  'relative after:pointer-events-none after:absolute after:-inset-x-1 after:-inset-y-2 after:rounded-md after:inset-ring-2 after:inset-ring-ring not-data-group-post-landed:after:hidden'

/** A post's props: its classes, and the mark it carries while it is the one landed on. */
export function botGroupPostLandedProps(landed: boolean | undefined, className: string) {
  return {
    'data-group-post-landed': landed ? '' : undefined,
    className: cn(LANDED_CLASS, className)
  }
}

/** Scrolls to the post a link or search names, loading older pages until it is there; returns the
 *  post it landed on while that post stays marked. */
export function useBotGroupPostLanding({
  roomId,
  messages,
  ready,
  hasEarlier,
  onLoadEarlier,
  leaveEnd,
  scrollRef,
  scrollTo
}: {
  roomId: string
  messages: readonly BotGroupMessage[]
  ready: boolean
  hasEarlier: boolean
  onLoadEarlier: () => void
  leaveEnd: () => void
  scrollRef: RefObject<HTMLElement | null>
  scrollTo: (index: number) => void
}): string | null {
  const target = useBotGroupPostTarget((state) =>
    state.target?.roomId === roomId ? state.target : null
  )
  // An object per landing, so opening the same post again scrolls and marks it again.
  const [landed, setLanded] = useState<{ postId: string } | null>(null)
  const land = useEffectEvent((wanted: NonNullable<typeof target>) => {
    const index = messages.findIndex(
      (message) =>
        message.id === wanted.postId ||
        message.turns.some((turn) => turn.operationId === wanted.postId)
    )
    const found = messages[index]
    if (found) {
      consumeBotGroupPostTarget(wanted)
      leaveEnd()
      scrollTo(index)
      setLanded({ postId: wanted.postId })
    } else if (hasEarlier) {
      onLoadEarlier()
    } else {
      consumeBotGroupPostTarget(wanted)
      toast.info(translate('bots.groups.post.gone', 'That message isn’t in this chat.'))
    }
  })
  useEffect(() => {
    if (ready && target) {
      land(target)
    }
  }, [ready, target, messages])
  useEffect(() => {
    if (landed === null) {
      return
    }
    // A reply can sit below the fold of the row scrolled to, once that row has its real height.
    const reveal = setTimeout(() => {
      const room = scrollRef.current
      const post = room?.querySelector('[data-group-post-landed]')
      if (
        room &&
        post &&
        post.getBoundingClientRect().bottom > room.getBoundingClientRect().bottom
      ) {
        post.scrollIntoView({ block: 'center' })
      }
    }, SETTLE_MS)
    const timer = setTimeout(() => setLanded(null), LANDED_MS)
    return () => {
      clearTimeout(reveal)
      clearTimeout(timer)
    }
  }, [landed, scrollRef])
  return landed?.postId ?? null
}
