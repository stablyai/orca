import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  BOT_ITEM_GROUP_ROWS,
  botItemGroupNextStep,
  type BotItemGroupId
} from '#shared/bots/bot-item-groups'
import { CHAT_TREE_CAPS } from '#shared/bots/chat-tree/bot-chat-tree'
import { shownRowCount } from '#shared/list-overflow'
import { botErrorMessage } from '../../core/bot-presentation'
import {
  rememberBotItemGroupRows,
  rememberedBotItemGroupRows
} from './bot-item-group-paging-memory'

/** How many of a group's rows show: as many as when its panel last showed it, back to the preview once
 *  `folded` turns true (in any window). */
export function useBotItemGroupPaging({
  panelKey,
  id,
  revealTo,
  loaded,
  total,
  onReadMore,
  folded
}: {
  panelKey: string
  id: BotItemGroupId
  /** Shows at least this many as the list mounts, so Back's row is among them. */
  revealTo: number
  loaded: number
  total: number
  onReadMore: (() => Promise<unknown>) | null
  folded: boolean
}): {
  shown: number
  listed: number
  moreReady: boolean
  /** `from`: the rows showing now, when not `listed`. */
  showMore: (from?: number) => void
  resetPreview: () => void
} {
  const [preview, setPreview] = useState(() => ({
    shown: Math.max(
      folded ? BOT_ITEM_GROUP_ROWS : rememberedBotItemGroupRows(panelKey, id),
      revealTo
    )
  }))
  const [reading, setReading] = useState(false)
  const [wasFolded, setWasFolded] = useState(folded)
  const resetPreview = (): void => setPreview({ shown: BOT_ITEM_GROUP_ROWS })
  if (folded !== wasFolded) {
    setWasFolded(folded)
    if (folded) {
      resetPreview()
    }
  }
  const { shown } = preview
  useEffect(() => rememberBotItemGroupRows(panelKey, id, shown), [panelKey, id, shown])
  const listed = Math.min(loaded, shownRowCount(total, shown))
  const moreReady = !reading && (onReadMore !== null || listed < loaded)
  const readTo = useLatestHandler(async (next: number): Promise<void> => {
    let reached = next
    setReading(true)
    try {
      await onReadMore?.()
    } catch (error) {
      toast.error(botErrorMessage(error))
      reached = Math.max(shown, loaded)
    }
    setReading(false)
    // A reset made while the page loaded wins.
    setPreview((current) => (current === preview ? { shown: reached } : current))
  })
  // Closed keeps only its first page while its panel is away: read back down to where it was open. Keyed
  // by the rows loaded, so a page that adds none ends it.
  const short = shown > BOT_ITEM_GROUP_ROWS && listed < Math.min(shown, total)
  const restoreFrom = short && !folded && onReadMore ? loaded : null
  useEffect(() => {
    if (restoreFrom !== null) {
      void readTo(shown)
    }
  }, [restoreFrom, readTo, shown])
  const showMore = (from = listed): void => {
    if (!moreReady) {
      return
    }
    const next = botItemGroupNextStep({ shown: from, step: CHAT_TREE_CAPS.step, loaded, total })
    if (next.read) {
      void readTo(next.shown)
    } else {
      setPreview({ shown: next.shown })
    }
  }
  return { shown, listed, moreReady, showMore, resetPreview }
}

/** A group's footer: Show N more, then Show fewer once more than its first rows show. */
export function BotItemGroupPaging({
  more,
  moreReady,
  onMore,
  onFewer
}: {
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
