import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOT_ITEM_GROUP_ROWS,
  botItemGroupNextStep,
  botItemGroupPageStep
} from '../../../../../shared/bots/bot-item-groups'
import { shownRowCount } from '../../../../../shared/list-overflow'
import { botErrorMessage } from '../bot-presentation'

export function useBotItemGroupPaging({
  initialShown,
  loaded,
  total,
  onReadMore
}: {
  initialShown: number
  loaded: number
  total: number
  onReadMore: (() => Promise<unknown>) | null
}): {
  listed: number
  reading: boolean
  showMore: () => void
  resetPreview: () => void
} {
  const [shown, setShown] = useState(initialShown)
  const [reading, setReading] = useState(false)
  const previewReset = useRef(0)
  const resetPreview = (): void => {
    previewReset.current += 1
    setShown(BOT_ITEM_GROUP_ROWS)
  }
  const showMore = async (): Promise<void> => {
    if (reading) {
      return
    }
    const next = botItemGroupNextStep({
      shown,
      step: botItemGroupPageStep(shown, loaded),
      loaded,
      total
    })
    if (next.read && onReadMore) {
      const resetAtStart = previewReset.current
      setReading(true)
      await onReadMore().catch((error: unknown) => toast.error(botErrorMessage(error)))
      setReading(false)
      // Keep the loaded page, but honor any preview reset made while it was loading.
      if (previewReset.current !== resetAtStart) {
        return
      }
    }
    setShown(next.shown)
  }
  return {
    listed: Math.min(loaded, shownRowCount(total, shown)),
    reading,
    showMore: () => void showMore(),
    resetPreview
  }
}

export function BotItemGroupPaging({
  closed,
  more,
  reading,
  onMore,
  onFewer
}: {
  closed: boolean
  more: number
  reading: boolean
  onMore: () => void
  onFewer: (() => void) | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const pagingButton = useRef<HTMLButtonElement | null>(null)
  if (more === 0 && !onFewer) {
    return null
  }
  const moreLabel = t('bots.items.group.showMore', 'Show {{count}} more', { count: more })
  if (!closed) {
    return (
      <button
        type="button"
        className="self-start py-0.5 pl-8 pr-2 text-xs text-muted-foreground hover:text-foreground"
        onClick={onMore}
      >
        {moreLabel}
      </button>
    )
  }
  const fewerLabel = onFewer ? t('bots.items.group.showFewer', 'Show fewer') : null
  return (
    <div className="flex flex-wrap gap-x-1 pl-7">
      <Button
        ref={pagingButton}
        type="button"
        variant="ghost-muted-inset"
        size="xs-compact"
        aria-disabled={reading && more > 0}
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
