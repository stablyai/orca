// The settings view's inset groups and rows: a muted card of rows under a small heading, with an optional foot line.
import { createContext, useContext } from 'react'
import { ChevronRight } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import type { BotSettingsPage } from './bot-settings-place'

/** True while the bot's host is unreachable: rows still open their subpage; their end controls are off. */
export const SettingsControlsOffContext = createContext(false)

export function BotSettingsSwitch(props: React.ComponentProps<typeof Switch>): React.JSX.Element {
  // Extend the pointer target into the row padding around the compact track.
  return <Switch {...props} size="compact" className="after:absolute after:-inset-2" />
}

// Hairlines between rows start at the text, under an icon only when both rows have one.
// Direct children mark themselves with `data-inset-row` (set by SettingsInsetRow) instead of
// using universal `> * + *`, which triggers Blink full-BODY subtree restyles on body insertions.
// Exported so rows capped in a scroller (SettingsGroupScrollRows) redraw them on their own parent.
export const SETTINGS_INSET_ROW_RULES = cn(
  '[&>[data-inset-row]+[data-inset-row]]:relative [&>[data-inset-row]+[data-inset-row]]:before:pointer-events-none [&>[data-inset-row]+[data-inset-row]]:before:absolute [&>[data-inset-row]+[data-inset-row]]:before:top-0',
  "[&>[data-inset-row]+[data-inset-row]]:before:right-0 [&>[data-inset-row]+[data-inset-row]]:before:left-3 [&>[data-inset-row]+[data-inset-row]]:before:border-t [&>[data-inset-row]+[data-inset-row]]:before:border-border [&>[data-inset-row]+[data-inset-row]]:before:content-['']",
  '[&>[data-inset-row][data-row-icon]+[data-inset-row][data-row-icon]]:before:left-[38px]'
)
const INSET_GROUP = cn(
  'overflow-hidden rounded-[10px] bg-foreground/[0.035]',
  SETTINGS_INSET_ROW_RULES
)

export function SettingsInsetGroup({
  title,
  action,
  foot,
  children,
  className,
  overflowVisible = false
}: {
  title?: React.ReactNode
  /** At the heading's end, such as Add. */
  action?: React.ReactNode
  foot?: React.ReactNode
  children: React.ReactNode
  className?: string
  /** Lets a popup open past the card; only for groups whose rows draw no edge-to-edge fill. */
  overflowVisible?: boolean
}): React.JSX.Element {
  return (
    <section className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {title || action ? (
        <div className="flex min-h-5 items-center gap-1.5 px-3">
          <h3 className="flex min-w-0 flex-1 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            {title}
          </h3>
          {action}
        </div>
      ) : null}
      <div className={cn(INSET_GROUP, overflowVisible && 'overflow-visible')}>{children}</div>
      {foot ? <p className="px-3 text-xs leading-[17px] text-muted-foreground">{foot}</p> : null}
    </section>
  )
}

// Where the end control drops under the text, by its kind: a select is wider than a button, so
// beside it the text would be squeezed into a narrow column well above 300px.
const WRAP_END = {
  button: {
    row: '@max-[300px]/settings-view:flex-wrap',
    end: '@max-[300px]/settings-view:basis-full @max-[300px]/settings-view:pl-6.5'
  },
  select: {
    row: '@max-[440px]/settings-view:flex-wrap @max-[440px]/settings-view:pb-3',
    end: '@max-[440px]/settings-view:min-w-0 @max-[440px]/settings-view:basis-full @max-[440px]/settings-view:pl-6.5 @max-[440px]/settings-view:[&_[data-slot=select-trigger]]:max-w-full'
  }
}

type SettingsInsetRowProps = {
  icon?: React.ReactNode
  title: React.ReactNode
  detail?: React.ReactNode
  /** The second line wraps instead of truncating, for descriptions. */
  wrapDetail?: boolean
  /** A short muted value at the row's end, such as "Local Mac"; shown only when it fits whole. */
  value?: React.ReactNode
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
  'flex min-h-11 w-full min-w-0 items-center gap-2.5 py-2 pr-2.5 pl-3 in-data-bot-settings-root:min-h-9 in-data-bot-settings-root:py-1 text-left text-[13px] outline-none'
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
      {/* With a value, the title keeps its width up to 70% and the value gives way first. */}
      <span className={cn('min-w-0', value ? 'max-w-[70%] flex-[1_0_auto]' : 'flex-1')}>
        <span
          className={cn(
            'block truncate font-medium leading-[18px]',
            muted ? 'text-muted-foreground' : null
          )}
        >
          {title}
        </span>
        {detail ? (
          <span
            className={cn(
              'block text-xs leading-4 text-muted-foreground',
              wrapDetail ? 'break-words' : 'truncate'
            )}
          >
            {detail}
          </span>
        ) : null}
      </span>
      {value ? (
        // Whole or not at all: a value wider than its room wraps past the empty first item onto a
        // clipped second line. Screen readers still hear "Computer, Local Mac" as the row's name.
        <span className="ml-auto flex h-4 min-w-0 flex-wrap justify-end overflow-hidden text-xs leading-4 text-muted-foreground">
          <span aria-hidden className="h-4 w-0 shrink-0" />
          <span className="shrink-0 whitespace-nowrap">
            <span className="sr-only">, </span>
            {value}
          </span>
        </span>
      ) : null}
    </>
  )
}

/** One row: opens a subpage when it has `onOpen` and no `end`; otherwise holds its control. */
export function SettingsInsetRow({
  end,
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
        data-settings-page={page}
        data-row-icon={text.icon ? '' : undefined}
        onClick={onOpen}
        className={cn(
          ROW,
          text.detail ? ROW_WITH_DETAIL : null,
          'transition-colors hover:bg-accent/60 focus-visible:bg-accent/60',
          className
        )}
      >
        <RowText {...text} />
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    )
  }
  return (
    <div
      data-inset-row=""
      data-row-icon={text.icon ? '' : undefined}
      className={cn(
        ROW,
        text.detail ? ROW_WITH_DETAIL : null,
        wrapEnd ? WRAP_END[wrapEnd].row : null,
        onOpen ? 'transition-colors has-[>button:hover]:bg-accent/60' : null,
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
            '-my-2 -ml-3 flex min-w-0 flex-1 items-center gap-2.5 self-stretch py-2 pl-3 in-data-bot-settings-root:-my-1 in-data-bot-settings-root:py-1 text-left outline-none focus-visible:bg-accent/60',
            text.detail ? 'in-data-bot-settings-root:-my-2 in-data-bot-settings-root:py-2' : null
          )}
        >
          <RowText {...text} />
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
