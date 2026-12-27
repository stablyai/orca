import type { ReactNode } from 'react'
import { AccountRowMoreMenu } from './account-row-more-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatClippedLine } from '../../native-chat/queue/use-native-chat-clipped-line'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { LoadingSpinner } from '../../ui/LoadingSpinner'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { returnFocusToCard } from './account-card-focus'
import { AccountTextTooltip } from './account-cut-text'
import { AccountProblemText, type AccountProblem } from './account-problem'
import { ACCOUNT_ROW_REVEAL_CLASS } from './account-row-reveal'
import { PausedAccountMark } from './paused-account-mark'
import { joinAccountDetails } from './scope/accounts-pane-runtime'

/** A small tag after an account card's name, such as the runtime it belongs to. */
export function AccountCardTag({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <Badge variant="accountRuntimeTag" className="max-w-32 shrink-0">
      <span className="truncate">{children}</span>
    </Badge>
  )
}

/** What kind of account a name is, small and quiet beside it. */
export function AccountNameNote({ children }: { children: ReactNode }): React.JSX.Element {
  return <span className="shrink-0 text-xs font-normal text-muted-foreground">{children}</span>
}

/** Stands in for account cards while there are none to show, such as no saved accounts yet. */
export function AccountCardPlaceholder({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="rounded-md border border-dashed border-border/70 px-3 py-4 text-xs text-muted-foreground">
      {children}
    </div>
  )
}

export function AccountCard({
  accountId,
  title,
  label,
  orderHandle,
  tags,
  active = false,
  paused = false,
  editing = false,
  renaming = false,
  problem,
  detail,
  fullDetail,
  notes,
  info,
  usage,
  action,
  menu,
  onSelect,
  selecting = false,
  selectDisabled = false
}: {
  accountId?: string
  title: ReactNode
  label?: string
  orderHandle?: ReactNode
  tags?: ReactNode
  active?: boolean
  paused?: boolean
  editing?: boolean
  renaming?: boolean
  problem?: AccountProblem | null
  detail?: ReactNode
  /** What `detail` shows on hover when it leaves something out. */
  fullDetail?: string
  /** Facts about the account shown only on hover or focus of its name. */
  notes?: readonly (string | null | undefined)[]
  info?: ReactNode
  usage?: ReactNode
  /** The one thing to do about this row, always in view; it stands where usage would. */
  action?: ReactNode
  menu?: ReactNode
  onSelect?: () => void
  selecting?: boolean
  selectDisabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [nameCut, measureName] = useNativeChatClippedLine(false)
  const [detailCut, measureDetail] = useNativeChatClippedLine(false)
  const plainTitle = typeof title === 'string' ? title : null
  const identity = label ?? plainTitle ?? ''
  const currentText = t('accounts.directory.active', 'Active')
  const switchText = t('accounts.directory.switch', 'Switch')
  const detailHover = typeof detail === 'string' ? (fullDetail ?? detail) : null
  const pausedInUse =
    active && paused ? t('accounts.pause.inUse', 'In use, paused from automatic switching') : null
  const hover = editing
    ? ''
    : joinAccountDetails([
        nameCut ? plainTitle : null,
        ...(notes ?? []),
        pausedInUse,
        detailCut ? detailHover : null
      ])
  const rowMenu =
    menu ??
    (active && onSelect && !selectDisabled ? (
      <AccountRowMoreMenu accountLabel={identity} reapply={{ disabled: !!selecting, onSelect }} />
    ) : null)
  const name = (
    <span className="flex min-w-0 max-w-full items-center gap-x-1.5 @max-[320px]:flex-wrap">
      <span
        ref={editing ? undefined : measureName}
        className={cn(
          'min-w-0 text-sm font-medium',
          !editing && 'truncate',
          renaming && 'opacity-60'
        )}
      >
        {title}
      </span>
      {renaming && !editing ? <LoadingSpinner className="size-3" /> : null}
      {active && (
        <Badge variant="accountTag" className="shrink-0">
          {currentText}
        </Badge>
      )}
      {tags}
    </span>
  )
  const showSwitch = !active && onSelect
  return (
    <div
      data-account-card=""
      data-saved-account={accountId}
      data-settings-row=""
      data-current={active || undefined}
      data-paused={paused || undefined}
      data-detail={detail ? '' : undefined}
      className="group/account-card @container relative min-w-0 py-2 pl-6"
    >
      {orderHandle ?? (paused && !active ? <PausedAccountMark /> : null)}
      <span role="status" className="sr-only">
        {active ? `${currentText} · ${identity}` : null}
      </span>
      <div className="flex min-h-7.5 min-w-0 items-center gap-x-3 @max-[460px]:grid @max-[460px]:grid-cols-[minmax(0,1fr)_auto_auto] @max-[460px]:gap-y-1">
        <div className="flex min-w-0 flex-1 flex-col items-start @max-[460px]:contents">
          {(info || problem) && !editing ? (
            <Popover>
              <AccountTextTooltip text={hover}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="link-quiet"
                    size="inlineInherit"
                    data-account-card-primary=""
                    className="min-w-0 max-w-full shrink justify-start justify-self-start text-left"
                    aria-label={joinAccountDetails([
                      t('accounts.directory.details', 'Details'),
                      identity,
                      active ? currentText : null,
                      pausedInUse,
                      problem?.lines[0]
                    ])}
                    // Enter that saved a rename can still be held when focus lands here.
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && event.repeat) {
                        event.preventDefault()
                      }
                    }}
                  >
                    {name}
                  </Button>
                </PopoverTrigger>
              </AccountTextTooltip>
              <PopoverContent
                tone="panel"
                align="start"
                collisionPadding={8}
                aria-label={identity}
                className="w-auto max-w-[calc(100vw-1rem)]"
              >
                {problem ? (
                  <AccountProblemText {...problem} />
                ) : (
                  <div className="scrollbar-sleek max-h-[var(--radix-popover-content-available-height)] w-80 max-w-full space-y-3 overflow-y-auto p-4 text-xs [overflow-wrap:anywhere]">
                    <div className="font-medium">{joinAccountDetails([identity, pausedInUse])}</div>
                    {info}
                  </div>
                )}
              </PopoverContent>
            </Popover>
          ) : (
            <AccountTextTooltip text={hover}>
              <div
                data-account-card-primary=""
                // The cut name and its notes are only on this tooltip, so Tab must reach it.
                tabIndex={hover ? 0 : -1}
                className="min-w-0 max-w-full rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                {name}
              </div>
            </AccountTextTooltip>
          )}
          {!detail ? null : typeof detail === 'string' ? (
            <AccountTextTooltip text={detailCut || detailHover !== detail ? detailHover : null}>
              <span
                ref={measureDetail}
                className="block min-w-0 max-w-full truncate text-xs text-muted-foreground @max-[460px]:col-span-full @max-[460px]:-mt-1 @max-[460px]:mb-1"
              >
                {detail}
              </span>
            </AccountTextTooltip>
          ) : (
            <div className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere] @max-[460px]:col-span-full">
              {detail}
            </div>
          )}
        </div>
        <div
          className={cn(
            'flex shrink-0 items-center gap-2 empty:hidden @max-[460px]:col-start-2 @max-[460px]:row-start-1',
            '@max-[320px]:col-span-full @max-[320px]:col-start-1 @max-[320px]:row-start-auto',
            // The narrowest rows keep the whole line for the name; Switch comes over its end.
            !action &&
              'can-hover:@max-[320px]:absolute can-hover:@max-[320px]:top-2 can-hover:@max-[320px]:right-10 can-hover:@max-[320px]:z-10'
          )}
        >
          {showSwitch ? (
            <span className={cn('rounded-md @max-[320px]:bg-card', ACCOUNT_ROW_REVEAL_CLASS)}>
              <Button
                type="button"
                variant="outline"
                size="toolbar"
                disabled={selectDisabled || selecting || editing}
                aria-busy={selecting || undefined}
                aria-label={`${switchText} · ${identity}`}
                data-account-switch=""
                onClick={(event) => {
                  if (event.currentTarget === document.activeElement) {
                    returnFocusToCard(event.currentTarget)
                  }
                  onSelect()
                }}
                className="relative min-w-16"
              >
                <span
                  className={cn(selecting && 'opacity-0 transition-opacity delay-200 duration-0')}
                >
                  {switchText}
                </span>
                {selecting && (
                  <span className="absolute inline-flex transition-opacity delay-200 duration-0 starting:opacity-0">
                    <LoadingSpinner className="size-3.5" />
                  </span>
                )}
              </Button>
            </span>
          ) : null}
          {action}
        </div>
        {usage && !action ? (
          <div className="flex min-w-0 shrink-0 items-center justify-end gap-1.5 empty:hidden @max-[460px]:col-span-full @max-[460px]:justify-start">
            {usage}
          </div>
        ) : null}
        <div
          className={cn(
            'flex w-7 shrink-0 justify-end @max-[460px]:col-start-3 @max-[460px]:row-start-1',
            ACCOUNT_ROW_REVEAL_CLASS
          )}
        >
          {rowMenu}
        </div>
      </div>
    </div>
  )
}
