import { useEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotItemNavRow } from './BotItemStepper'
import {
  BOT_ITEM_RAIL_CARD,
  BOT_ITEM_RAIL_ICON,
  BOT_ITEM_RAIL_OVER,
  BOT_ITEM_RAIL_ROW,
  BOT_ITEM_RAIL_UNDER
} from './activity/bot-item-activity-rail'

const BAR =
  'block max-w-full animate-pulse rounded bg-muted-foreground/15 motion-reduce:animate-none'
// Why: a read that lands within 150 ms shows nothing rather than a one-frame flash of bars.
const HOLD = 'animate-in fade-in-0 fill-mode-backwards delay-150 motion-reduce:duration-0'

/** WorkerStartRow's geometry: its time moves under the line in a narrow list. */
function EventBars({ width, rail }: { width: string; rail: string }): React.JSX.Element {
  return (
    <div className={cn('@container/worker-start', rail)}>
      <div
        className={cn(
          'relative grid min-h-6 grid-cols-[20px_minmax(0,1fr)] items-start gap-x-2 px-4 py-1 @min-[380px]/worker-start:grid-cols-[20px_minmax(0,1fr)_auto]',
          BOT_ITEM_RAIL_ROW
        )}
      >
        <span className={cn('flex size-5 items-center justify-center', BOT_ITEM_RAIL_ICON)}>
          <span className={cn(BAR, 'size-3 rounded-full')} />
        </span>
        <span className="flex h-5 min-w-0 items-center">
          <span className={cn(BAR, 'h-2.5', width)} />
        </span>
        <span className="col-start-2 flex h-4 items-center @min-[380px]/worker-start:col-start-3 @min-[380px]/worker-start:h-5">
          <span className={cn(BAR, 'h-2 w-11')} />
        </span>
      </div>
    </div>
  )
}

/** BotItemActivityCard's quiet geometry. */
function CardBars({ name, lines }: { name: string; lines: readonly string[] }): React.JSX.Element {
  return (
    <div className={cn(BOT_ITEM_RAIL_OVER, BOT_ITEM_RAIL_UNDER)}>
      <div className={cn('relative my-1.5', BOT_ITEM_RAIL_CARD)}>
        <div className="rounded-[12px] bg-foreground/[0.032] px-4 py-3.5 inset-ring inset-ring-foreground/[0.045]">
          <div className="mb-2.5 flex h-5 items-center gap-2">
            <span className={cn(BAR, 'size-5 shrink-0')} />
            <span className={cn(BAR, 'h-2.5', name)} />
            <span className={cn(BAR, 'ml-auto h-2 w-11 shrink-0')} />
          </div>
          {lines.map((width) => (
            <div key={width} className="flex h-[19px] items-center">
              <span className={cn(BAR, 'h-2.5', width)} />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function ActivityBars(): React.JSX.Element {
  return (
    <div aria-hidden="true" data-bot-item-activity-skeleton="" className="flex flex-col">
      <EventBars width="w-[62%]" rail={BOT_ITEM_RAIL_UNDER} />
      <CardBars name="w-24" lines={['w-[94%]', 'w-[58%]']} />
      <CardBars name="w-20" lines={['w-[88%]', 'w-[97%]', 'w-[41%]']} />
      <EventBars width="w-[46%]" rail={BOT_ITEM_RAIL_OVER} />
    </div>
  )
}

/** An open item's Activity while its first read is out. */
export function BotItemActivityLoading(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="status" className={HOLD}>
      <span className="sr-only">{t('bots.items.view.loading', 'Loading item…')}</span>
      <ActivityBars />
    </div>
  )
}

/** The whole item page, opened from a link. Silent: the pane's own announcer says it is loading. */
export function BotItemLoading(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div aria-busy="true" className="min-h-0 flex-1 overflow-hidden">
      <div aria-hidden="true" className={cn('flex min-h-full flex-col', HOLD)}>
        <div className="flex shrink-0 flex-col gap-1.5 border-b border-border/60 px-3.5 pt-1 pb-2">
          <div>
            <div className="flex h-[21px] items-center">
              <span className={cn(BAR, 'h-3.5 w-3/4 max-w-[365px]')} />
            </div>
            <div className="flex h-6 items-center">
              <span className={cn(BAR, 'h-2.5 w-1/2 max-w-[250px]')} />
            </div>
          </div>
          <div className="flex h-6 min-w-0 items-center gap-1">
            <span className={cn(BAR, 'h-5 w-[38%] max-w-40 rounded-md')} />
            <span className={cn(BAR, 'h-5 w-[32%] max-w-36 rounded-md')} />
          </div>
        </div>
        <div className="flex flex-1 flex-col gap-4 px-3.5 pt-2 pb-2">
          <dl className="grid grid-cols-[minmax(84px,min-content)_minmax(0,1fr)] items-start gap-x-2 gap-y-1 text-xs @max-[284px]:grid-cols-[minmax(72px,min-content)_minmax(0,1fr)]">
            <dt className="leading-6 text-muted-foreground">
              {t('bots.items.field.chat', 'Chat')}
            </dt>
            <dd className="flex h-6 min-w-0 items-center">
              <span className={cn(BAR, 'h-2.5 w-[70%] max-w-[220px]')} />
            </dd>
            <dt className="leading-[18px] text-muted-foreground">
              {t('bots.items.field.doneMeans', 'Done means')}
            </dt>
            <dd className="min-w-0">
              <div className="flex h-[18px] items-center">
                <span className={cn(BAR, 'h-2.5 w-full max-w-[420px]')} />
              </div>
              <div className="flex h-[18px] items-center">
                <span className={cn(BAR, 'h-2.5 w-[62%] max-w-[270px]')} />
              </div>
              <div className="flex h-[18px] items-center">
                <span className={cn(BAR, 'h-2.5 w-[36%] max-w-[150px]')} />
              </div>
            </dd>
          </dl>
          <div>
            <div className="mb-1.5 text-xs text-muted-foreground">
              {t('bots.items.view.activity', 'Activity')}
            </div>
            <ActivityBars />
          </div>
        </div>
      </div>
    </div>
  )
}

/** No item to show yet (reading, or the read failed): the arrows still sit at the bottom, and it holds
 *  focus a removed control (Retry) dropped. */
export function BotItemUnread(p: {
  takeFocus?: () => boolean
  failed: boolean
  deleted: boolean
  nav?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const { takeFocus, failed, deleted, nav, children } = p
  const pane = useRef<HTMLDivElement | null>(null)
  useEffect(
    () => void (takeFocus?.() && pane.current?.focus({ preventScroll: true })),
    [takeFocus, failed, deleted]
  )
  return (
    <div
      ref={pane}
      tabIndex={-1}
      data-bot-item-focus-home=""
      className="flex min-h-0 flex-1 flex-col outline-none"
    >
      {children}
      {nav ? <BotItemNavRow nav={nav} /> : null}
    </div>
  )
}
