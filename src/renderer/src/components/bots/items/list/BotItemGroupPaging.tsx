import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_ITEM_GROUP_ROWS,
  botItemGroupNextStep,
  botItemGroupPageStep
} from '../../../../../../shared/bots/bot-item-groups'
import { shownRowCount } from '../../../../../../shared/list-overflow'
import { botErrorMessage } from '../../core/bot-presentation'

// How many rows each opened group shows, until Orca restarts: opening an item unmounts the list.
const openedGroups = new Map<string, number>()

/** How many of a group's rows show: as many as when its list last showed it, back to the preview once
 *  `folded` turns true (in any window). */
export function useBotItemGroupPaging({
  initialShown,
  loaded,
  total,
  onReadMore,
  folded,
  memoryKey
}: {
  initialShown: number
  loaded: number
  total: number
  onReadMore: (() => Promise<unknown>) | null
  folded: boolean
  memoryKey: string
}): {
  listed: number
  expanded: boolean
  moreReady: boolean
  showMore: () => void
  setExpanded: (expanded: boolean) => void
} {
  const [preview, setPreview] = useState(() => ({
    shown: Math.max(initialShown, openedGroups.get(memoryKey) ?? 0)
  }))
  const [reading, setReading] = useState(false)
  const [wasFolded, setWasFolded] = useState(folded)
  const setExpanded = (expanded: boolean): void =>
    setPreview({ shown: expanded ? Infinity : BOT_ITEM_GROUP_ROWS })
  if (folded !== wasFolded) {
    setWasFolded(folded)
    if (folded) {
      setExpanded(false)
    }
  }
  const { shown } = preview
  const expanded = shown > BOT_ITEM_GROUP_ROWS
  useEffect(() => {
    if (expanded) {
      openedGroups.set(memoryKey, shown)
    } else {
      openedGroups.delete(memoryKey)
    }
  }, [memoryKey, expanded, shown])
  // Only a group with more on its host opens in parts.
  const listed =
    expanded && total <= loaded ? loaded : Math.min(loaded, shownRowCount(total, shown))
  const moreReady = !reading && (onReadMore !== null || listed < loaded)
  const showMore = async (): Promise<void> => {
    if (!moreReady) {
      return
    }
    const next = botItemGroupNextStep({
      shown,
      step: botItemGroupPageStep(shown, loaded),
      loaded,
      total
    })
    if (next.read && onReadMore) {
      setReading(true)
      await onReadMore().catch((error: unknown) => toast.error(botErrorMessage(error)))
      setReading(false)
    }
    // A reset made while the page loaded wins.
    setPreview((current) => (current === preview ? { shown: next.shown } : current))
  }
  return { listed, expanded, moreReady, showMore: () => void showMore(), setExpanded }
}

export function BotItemGroupPaging({
  closed,
  more,
  moreReady,
  onMore,
  onFewer
}: {
  closed: boolean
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
  const moreLabel = t('bots.items.group.showMore', 'Show {{count}} more', { count: more })
  const fewerLabel = onFewer ? t('bots.items.group.showFewer', 'Show fewer') : null
  if (!closed) {
    return (
      <button
        type="button"
        className="self-start py-0.5 pl-8 pr-2 text-xs text-muted-foreground hover:text-foreground"
        onClick={more > 0 ? onMore : (onFewer ?? undefined)}
      >
        {more > 0 ? moreLabel : fewerLabel}
      </button>
    )
  }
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
