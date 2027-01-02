import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatClippedLine } from '../../native-chat/queue/use-native-chat-clipped-line'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { LoadingSpinner } from '../../ui/LoadingSpinner'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { useTrackAccountAction } from './account-action-telemetry'
import { returnFocusToCard } from './account-card-focus'
import { AccountTextTooltip } from './account-cut-text'
import { AccountFactsLine, useCutLine } from './account-facts-line'
import { AccountProblemText, type AccountProblem } from './account-problem'
import { ACCOUNT_ROW_REVEAL_CLASS } from './account-row-reveal'
import { PausedAccountMark } from './paused-account-mark'
import { joinAccountDetails } from './scope/accounts-pane-runtime'

const NO_FACTS: readonly string[] = []

/** A small tag after an account card's name, such as the runtime it belongs to. */
export function AccountCardTag({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <Badge variant="accountRuntimeTag" className="max-w-32 shrink-0">
      <span className="truncate">{children}</span>
    </Badge>
  )
}

/** Stands in for account cards while there are none to show, such as no saved accounts yet. */
export function AccountCardPlaceholder({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="rounded-md border border-dashed border-border/70 px-3 py-4 text-xs text-muted-foreground">
      {children}
    </div>
  )
}

function accountActionClasses(offer: ReactNode, action: ReactNode, shortAction: boolean): string {
  return cn(
    'flex shrink-0 items-center gap-2 empty:hidden @max-[580px]:row-start-1',
    offer ? '@max-[580px]:col-start-3 @max-[580px]:justify-self-end' : '@max-[580px]:col-start-2',
    // In the narrowest rows the button goes under the name, in view, before the name is cut away.
    action && !shortAction
      ? '@max-[400px]:col-span-full @max-[400px]:flex-wrap @max-[400px]:col-start-1 @max-[400px]:row-start-auto'
      : '@max-[320px]:col-span-full @max-[320px]:col-start-1 @max-[320px]:row-start-auto'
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
  facts = NO_FACTS,
  email,
  fullFacts = facts,
  detail,
  folder,
  notes,
  info,
  usage,
  offer,
  action,
  shortAction = false,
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
  /** Who the account belongs to and its plan, on one line under its name. */
  facts?: readonly string[]
  /** The email of an account shown by another name; it ends that line and is cut first. */
  email?: string | null
  /** What that line shows on hover when it leaves something out. */
  fullFacts?: readonly string[]
  /** A sentence under the name, such as what a switch does; it wraps and is never cut. */
  detail?: ReactNode
  /** A full-width line under the row, such as the account's config folder. */
  folder?: ReactNode
  /** Facts about the account shown only on hover or focus of its name. */
  notes?: readonly (string | null | undefined)[]
  info?: ReactNode
  usage?: ReactNode
  /** Something this account can also do, always in view right after its name, whose email is cut first. */
  offer?: ReactNode
  /** The one thing to do about this row, always in view; it stands where usage would. */
  action?: ReactNode
  /** The action is short enough to stay beside the name in narrow rows. */
  shortAction?: boolean
  menu?: ReactNode
  onSelect?: () => void
  selecting?: boolean
  selectDisabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const trackAction = useTrackAccountAction()
  const [nameCut, measureName] = useNativeChatClippedLine(false)
  const [factsCut, measureFacts] = useCutLine()
  const plainTitle = typeof title === 'string' ? title : null
  const identity = label ?? plainTitle ?? ''
  const currentText = t('accounts.directory.active', 'Active')
  const switchText = t('accounts.directory.switch', 'Switch')
  const withEmail = email ? [email] : []
  const allFacts = [...fullFacts, ...withEmail].join(' | ') || null
  const pausedInUse =
    active && paused ? t('accounts.pause.inUse', 'In use, paused from automatic switching') : null
  const hover = editing
    ? ''
    : joinAccountDetails([
        nameCut ? plainTitle : null,
        ...(notes ?? []),
        pausedInUse,
        factsCut && allFacts !== notes?.[0] ? allFacts : null
      ])
  const name = (
    <span
      className={cn(
        'flex min-w-0 max-w-full items-center gap-x-1.5 gap-y-0.5',
        !offer && 'flex-wrap'
      )}
    >
      <span
        ref={editing ? undefined : measureName}
        className={cn(
          'text-sm font-medium',
          // Keeps eight or more letters: with less room, the tags go under the name first.
          editing ? 'min-w-0' : 'max-w-max min-w-0 flex-[1_1_8rem] truncate',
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
  // Under 580px a row turns narrow: at least eight letters of its email stay beside its buttons in every
  // language. Closed providers turn at 670px of the list, which is the same point.
  const showSwitch = !active && onSelect
  return (
    <div
      data-account-card=""
      data-saved-account={accountId}
      data-settings-row=""
      data-current={active || undefined}
      data-paused={paused || undefined}
      data-detail={detail || facts.length || email ? '' : undefined}
      className="group/account-card @container relative min-w-0 py-2 pl-6"
    >
      {orderHandle ?? (paused && !active ? <PausedAccountMark /> : null)}
      <span role="status" className="sr-only">
        {active ? `${currentText} · ${identity}` : null}
      </span>
      <div
        className={cn(
          'flex min-h-7.5 min-w-0 items-center gap-x-3 @max-[580px]:grid @max-[580px]:gap-y-1',
          offer
            ? cn(
                '@max-[580px]:gap-x-2',
                // Only Switch may take room from the email; without it that column would hold some for nothing.
                showSwitch
                  ? '@max-[580px]:grid-cols-[minmax(0,max-content)_auto_minmax(max-content,1fr)_auto]'
                  : '@max-[580px]:grid-cols-[minmax(0,max-content)_auto_minmax(0,1fr)_auto]'
              )
            : '@max-[580px]:grid-cols-[minmax(0,1fr)_auto_auto]'
        )}
      >
        <div
          className={cn(
            'flex min-w-0 flex-col items-start @max-[580px]:contents',
            !offer && 'flex-1'
          )}
        >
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
          {facts.length || email ? (
            <AccountFactsLine
              facts={facts}
              email={email}
              hover={factsCut || fullFacts.join() !== facts.join() ? allFacts : null}
              measure={measureFacts}
            />
          ) : null}
          {detail ? (
            <div className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere] @max-[580px]:col-span-full">
              {detail}
            </div>
          ) : null}
        </div>
        {offer && (
          <div className="mr-auto flex shrink-0 @max-[580px]:col-start-2 @max-[580px]:row-start-1 @max-[580px]:-my-1">
            {offer}
          </div>
        )}
        <div className={accountActionClasses(offer, action, shortAction)}>
          {showSwitch ? (
            <span
              className={cn(
                ACCOUNT_ROW_REVEAL_CLASS,
                '@max-[320px]:pointer-events-auto! @max-[320px]:opacity-100!'
              )}
            >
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
                  trackAction('switch')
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
          <div className="flex min-w-0 shrink-0 items-center justify-end gap-1.5 empty:hidden @max-[580px]:col-span-full @max-[580px]:justify-start">
            {usage}
          </div>
        ) : null}
        <div
          className={cn(
            'flex w-7 shrink-0 justify-end @max-[580px]:row-start-1',
            offer ? '@max-[580px]:col-start-4' : '@max-[580px]:col-start-3',
            ACCOUNT_ROW_REVEAL_CLASS
          )}
        >
          {menu}
        </div>
      </div>
      {folder ? <div className="mt-1 min-w-0">{folder}</div> : null}
    </div>
  )
}
