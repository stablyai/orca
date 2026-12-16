// The settings view's inset groups and rows: a muted card of rows under a small heading, with an optional foot line.
import { createContext, useContext } from 'react'
import { ChevronRight } from 'lucide-react'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Switch } from '@/components/ui/switch'
import { SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/class-names'
import type { BotSettingsPage } from './bot-settings-place'

/** True while the bot's host is unreachable: rows still open their subpage; their end controls are off. */
export const SettingsControlsOffContext = createContext(false)

export function BotSettingsSwitch(props: React.ComponentProps<typeof Switch>): React.JSX.Element {
  // Extend the pointer target into the row padding around the compact track.
  return <Switch {...props} size="compact" className="after:absolute after:-inset-2" />
}

export function SettingsPageGroup({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <SettingsGroup title={title} bodyClassName="px-0">
      {children}
    </SettingsGroup>
  )
}

// Hairlines between rows start at the text, under an icon only when both rows have one.
// Direct children mark themselves with `data-inset-row` (set by SettingsInsetRow) instead of
// using universal `> * + *`, which triggers Blink full-BODY subtree restyles on body insertions.
const INSET_GROUP = cn(
  'overflow-hidden rounded-[10px] bg-foreground/[0.035]',
  '[&>[data-inset-row]+[data-inset-row]]:relative [&>[data-inset-row]+[data-inset-row]]:before:pointer-events-none [&>[data-inset-row]+[data-inset-row]]:before:absolute [&>[data-inset-row]+[data-inset-row]]:before:top-0',
  "[&>[data-inset-row]+[data-inset-row]]:before:right-0 [&>[data-inset-row]+[data-inset-row]]:before:left-3 [&>[data-inset-row]+[data-inset-row]]:before:border-t [&>[data-inset-row]+[data-inset-row]]:before:border-border [&>[data-inset-row]+[data-inset-row]]:before:content-['']",
  '[&>[data-inset-row][data-row-icon]+[data-inset-row][data-row-icon]]:before:left-[38px]'
)

export function SettingsInsetGroup({
  title,
  action,
  foot,
  children,
  className
}: {
  title?: React.ReactNode
  /** At the heading's end, such as Add. */
  action?: React.ReactNode
  foot?: React.ReactNode
  children: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <section className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {title || action ? (
        <div className="flex min-h-5 flex-wrap items-center gap-x-1.5 gap-y-0.5 px-3">
          <h3 className="flex min-w-0 grow basis-auto items-center gap-1.5 text-xs font-medium wrap-anywhere text-muted-foreground">
            {title}
          </h3>
          {action}
        </div>
      ) : null}
      <div className={INSET_GROUP}>{children}</div>
      {foot ? (
        <p className="px-3 text-xs leading-[17px] wrap-anywhere text-muted-foreground">{foot}</p>
      ) : null}
    </section>
  )
}

export function SettingsSelectTrigger({ label }: { label: string }): React.JSX.Element {
  return (
    <SelectTrigger
      size="xs"
      aria-label={label}
      className="h-auto min-h-7 max-w-full text-left whitespace-normal @max-[320px]/settings-view:w-full"
    >
      <span className="min-w-0 py-1">
        <SelectValue />
      </span>
    </SelectTrigger>
  )
}

const WRAP_END = {
  button: {
    row: '@max-[300px]/settings-view:flex-wrap',
    end: '@max-[300px]/settings-view:basis-full @max-[300px]/settings-view:pl-6.5'
  },
  select: {
    row: '@max-[320px]/settings-view:flex-wrap @max-[320px]/settings-view:gap-y-1 @max-[320px]/settings-view:pb-2',
    end: 'min-w-0 max-w-[60%] @max-[320px]/settings-view:max-w-full @max-[320px]/settings-view:basis-full @max-[320px]/settings-view:pl-6.5'
  }
}

type SettingsInsetRowProps = {
  icon?: React.ReactNode
  title: React.ReactNode
  detail?: React.ReactNode
  /** The second line wraps instead of truncating, for descriptions. */
  wrapDetail?: boolean
  /** A short muted value at the row's end, such as "Local Mac". */
  value?: React.ReactNode
  /** The affordance on a navigable row. */
  indicator?: React.ReactNode
  /** A control at the row's end (a switch, a button). Without one, `onOpen` draws a chevron. */
  end?: React.ReactNode
  onOpen?: () => void
  /** The subpage it opens, so Back returns focus here. */
  page?: BotSettingsPage
  /** Wraps the end control under the text when the host is narrow, by the control's kind. */
  wrapEnd?: keyof typeof WRAP_END
  muted?: boolean
  className?: string
}

const ROW =
  'flex min-h-11 w-full min-w-0 items-center gap-2.5 py-2 pr-2.5 pl-3 in-data-bot-settings-root:min-h-9 in-data-bot-settings-root:py-1.5 in-data-bot-settings-page:px-5 in-data-bot-settings-page:text-sm text-left text-[13px] outline-none'
// A two-line row keeps the full padding in the compact root, so its text sits as far in as a one-line row's.
const ROW_WITH_DETAIL = 'in-data-bot-settings-root:py-2'

function RowText({
  icon,
  title,
  detail,
  wrapDetail,
  value,
  muted
}: Pick<
  SettingsInsetRowProps,
  'icon' | 'title' | 'detail' | 'wrapDetail' | 'value' | 'muted'
>): React.JSX.Element {
  return (
    <>
      {icon ? (
        <span
          className={cn(
            'flex w-4 shrink-0 justify-center text-muted-foreground [&_svg]:size-4 in-data-bot-settings-root:[&_svg]:size-3.5',
            detail ? 'self-start pt-px' : null
          )}
        >
          {icon}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
        <span
          className={cn(
            'min-w-0 grow font-medium leading-[18px] wrap-anywhere',
            muted ? 'text-muted-foreground' : null
          )}
        >
          {title}
        </span>
        {detail ? (
          <span
            className={cn(
              'min-w-0 basis-full text-xs leading-4 text-muted-foreground',
              wrapDetail ? 'wrap-anywhere' : 'truncate'
            )}
          >
            {detail}
          </span>
        ) : null}
        {value ? (
          <span
            className={cn(
              'min-w-0 text-xs leading-4 wrap-anywhere text-muted-foreground in-data-bot-settings-page:text-settings-detail',
              typeof value === 'string' && 'line-clamp-2'
            )}
          >
            <span className="sr-only">, </span>
            {value}
          </span>
        ) : null}
      </span>
    </>
  )
}

const DEFAULT_INDICATOR = <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />

/** A row can open a subpage, hold a control, or do both with separate targets. */
export function SettingsInsetRow({
  end,
  indicator = DEFAULT_INDICATOR,
  onOpen,
  page,
  wrapEnd,
  className,
  ...text
}: SettingsInsetRowProps): React.JSX.Element {
  const controlsOff = useContext(SettingsControlsOffContext)
  if (onOpen && end === undefined) {
    return (
      <button
        type="button"
        data-inset-row=""
        data-settings-row=""
        data-settings-row-hover=""
        data-settings-page={page}
        data-row-icon={text.icon ? '' : undefined}
        onClick={onOpen}
        className={cn(
          ROW,
          text.detail ? ROW_WITH_DETAIL : null,
          'transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
          className
        )}
      >
        <RowText {...text} />
        {indicator}
      </button>
    )
  }
  return (
    <div
      data-inset-row=""
      data-settings-row=""
      data-row-icon={text.icon ? '' : undefined}
      className={cn(
        ROW,
        text.detail ? ROW_WITH_DETAIL : null,
        wrapEnd ? WRAP_END[wrapEnd].row : null,
        onOpen ? 'transition-colors has-[>button:hover]:bg-accent' : null,
        className
      )}
    >
      {onOpen ? (
        // The text opens the subpage; the control at the end acts on its own.
        <button
          type="button"
          data-settings-page={page}
          onClick={onOpen}
          className={cn(
            '-my-2 -ml-3 flex min-w-0 flex-1 items-center gap-2.5 self-stretch py-2 pl-3 in-data-bot-settings-root:-my-1.5 in-data-bot-settings-root:py-1.5 in-data-bot-settings-page:-ml-5 in-data-bot-settings-page:pl-5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
            text.detail ? 'in-data-bot-settings-root:-my-2 in-data-bot-settings-root:py-2' : null
          )}
        >
          <RowText {...text} />
          {indicator}
        </button>
      ) : (
        <RowText {...text} />
      )}
      {end ? (
        <fieldset
          disabled={controlsOff}
          className={cn(
            'flex shrink-0 items-center gap-1.5',
            wrapEnd ? WRAP_END[wrapEnd].end : null
          )}
        >
          {end}
        </fieldset>
      ) : null}
    </div>
  )
}
