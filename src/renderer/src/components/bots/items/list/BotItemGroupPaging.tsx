import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { BOT_ITEM_GROUP_ROWS, botItemGroupNextStep } from '#shared/bots/bot-item-groups'
import { CHAT_TREE_CAPS } from '#shared/bots/chat-tree/bot-chat-tree'
import { shownRowCount } from '#shared/list-overflow'
import { botErrorMessage } from '../../core/bot-presentation'
import { shownBotItemGroupRows } from './bot-item-group-paging-memory'

/** How many of a group's rows show: as many as when its list last showed it, back to the preview once
 *  `folded` turns true (in any window) or its rows fit there. */
export function useBotItemGroupPaging({
  memoryKey,
  revealTo,
  loaded,
  total,
  ready,
  settled,
  onReadMore,
  folded
}: {
  memoryKey: string
  /** Shows at least this many as the list mounts, so Back's row is among them. */
  revealTo: number
  loaded: number
  total: number
  /** The list is its view's own: not loading, nor held up while another view loads. */
  ready: boolean
  /** `total` is the group's real count: ready, online and not a search's. */
  settled: boolean
  onReadMore: (() => Promise<unknown>) | null
  folded: boolean
}) {
  const [preview, setPreview] = useState(() => ({
    shown: Math.max(
      BOT_ITEM_GROUP_ROWS,
      folded ? 0 : (shownBotItemGroupRows.get(memoryKey) ?? 0),
      revealTo
    )
  }))
  const [reading, setReading] = useState(false)
  const [wasFolded, setWasFolded] = useState(folded)
  const { shown } = preview
  const resetPreview = (): void => setPreview({ shown: BOT_ITEM_GROUP_ROWS })
  const fits = settled && shownRowCount(total, BOT_ITEM_GROUP_ROWS) === total
  if (folded !== wasFolded) {
    setWasFolded(folded)
  }
  if (shown > BOT_ITEM_GROUP_ROWS && (fits || (folded && !wasFolded))) {
    resetPreview()
  }
  useEffect(() => {
    if (shown > BOT_ITEM_GROUP_ROWS) {
      shownBotItemGroupRows.set(memoryKey, shown)
    } else {
      shownBotItemGroupRows.delete(memoryKey)
    }
  }, [memoryKey, shown])
  // The one read out, let go with the list or once another view replaces it.
  const pending = useRef<Promise<unknown> | null>(null)
  useLayoutEffect(() => () => void (pending.current = null), [])
  useLayoutEffect(() => {
    if (!ready) {
      pending.current = null
      setReading(false)
    }
  }, [ready])
  const listed = Math.min(loaded, shownRowCount(total, shown))
  const moreReady = !reading && (onReadMore !== null || listed < loaded)
  /** `from`: the rows showing now, when not `listed`. */
  const showMore = async (from = listed): Promise<void> => {
    if (!moreReady || pending.current) {
      return
    }
    const next = botItemGroupNextStep({ shown: from, step: CHAT_TREE_CAPS.step, loaded, total })
    let reached = next.shown
    if (next.read && onReadMore) {
      const read = onReadMore()
      pending.current = read
      setReading(true)
      try {
        await read
      } catch (error) {
        reached = Math.max(shown, loaded)
        if (pending.current === read) {
          toast.error(botErrorMessage(error))
        }
      }
      if (pending.current !== read) {
        return
      }
      pending.current = null
      setReading(false)
    }
    // A reset made while the page loaded wins.
    setPreview((current) => (current === preview ? { shown: reached } : current))
  }
  return { shown, listed, moreReady, showMore, resetPreview }
}

/** A group's footer: Show N more, then Show fewer once more than its first rows show. */
export function BotItemGroupPaging({
  name,
  more,
  moreReady,
  onMore,
  onFewer
}: {
  /** The group's name, which describes the buttons to a screen reader. */
  name: string
  /** Rows not showing. */
  more: number
  moreReady: boolean
  onMore: () => void
  onFewer: (() => void) | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const pagingButton = useRef<HTMLButtonElement | null>(null)
  if (more === 0 && !onFewer) {
    return null
  }
  const moreLabel = t('bots.items.group.showMore', 'Show {{count}} more', {
    count: shownRowCount(more, CHAT_TREE_CAPS.step)
  })
  const fewerLabel = onFewer ? t('bots.items.group.showFewer', 'Show fewer') : null
  return (
    <div className="flex flex-wrap gap-x-1 pl-7">
      <Button
        ref={pagingButton}
        type="button"
        aria-description={name}
        variant="ghost-muted-inset"
        size="xs-compact"
        aria-disabled={more > 0 && !moreReady}
        onClick={more > 0 ? onMore : (onFewer ?? undefined)}
      >
        {more > 0 ? moreLabel : fewerLabel}
      </Button>
      {more > 0 && onFewer ? (
        <Button
          type="button"
          aria-description={name}
          variant="ghost-muted-inset"
          size="xs-compact"
          onClick={() => {
            pagingButton.current?.focus({ preventScroll: true })
            onFewer()
          }}
        >
          {fewerLabel}
        </Button>
      ) : null}
    </div>
  )
}
