import { AccountRowMoreMenu } from './account-row-more-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { LoadingSpinner } from '../../ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { returnFocusToCard } from './account-card-focus'
import { PausedAccountBadge } from './paused-account-badge'
import { joinAccountDetails } from './scope/accounts-pane-runtime'

const TAG_VARIANTS = {
  runtime: 'accountRuntimeTag',
  attention: 'accountAttentionTag'
} as const

/** A small tag after an account card's name: its runtime or a sign-in to fix. */
export function AccountCardTag({
  tone,
  children
}: {
  tone: keyof typeof TAG_VARIANTS
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Badge
      variant={TAG_VARIANTS[tone]}
      className="h-auto min-h-4 max-w-full whitespace-normal [overflow-wrap:anywhere]"
    >
      {children}
    </Badge>
  )
}

/** Why a sibling: the badge must stay focusable and undimmed, never nested in the name's button. */
function withPausedBadge(primary: React.ReactNode, paused: boolean): React.ReactNode {
  return paused ? (
    <span className="flex min-w-0 max-w-full items-center gap-1.5 justify-self-start">
      {primary}
      <PausedAccountBadge />
    </span>
  ) : (
    primary
  )
}

function withTitleHint(primary: React.ReactElement, hint: string | undefined): React.ReactNode {
  return hint ? (
    <Tooltip>
      <TooltipTrigger asChild>{primary}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="max-w-xs break-words">
        {hint}
      </TooltipContent>
    </Tooltip>
  ) : (
    primary
  )
}

/** Stands in for account cards while there are none to show, such as no saved accounts yet. */
export function AccountCardPlaceholder({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="rounded-md border border-dashed border-border/70 px-3 py-4 text-xs text-muted-foreground">
      {children}
    </div>
  )
}

export function AccountCard({
  accountId,
  title,
  titleHint,
  label,
  orderHandle,
  tags,
  stateLabel,
  active = false,
  paused = false,
  editing = false,
  renaming = false,
  attention,
  detail,
  info,
  usage,
  actions,
  stackActions = false,
  onSelect,
  selecting = false,
  selectDisabled = false
}: {
  accountId?: string
  title: React.ReactNode
  /** Explains the name on hover and keyboard focus. */
  titleHint?: string
  label?: string
  orderHandle?: React.ReactNode
  tags?: React.ReactNode
  /** The state shown in `tags`, for the details button's accessible name. */
  stateLabel?: string
  active?: boolean
  paused?: boolean
  editing?: boolean
  renaming?: boolean
  attention?: boolean | string
  detail?: React.ReactNode
  info?: React.ReactNode
  usage?: React.ReactNode
  actions?: React.ReactNode
  stackActions?: boolean
  onSelect?: () => void
  selecting?: boolean
  selectDisabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const identity = label ?? (typeof title === 'string' ? title : '')
  const currentText = t('accounts.directory.active', 'Active')
  const nameWithState = joinAccountDetails([
    identity,
    active ? currentText : null,
    stateLabel,
    typeof attention === 'string' ? attention : null
  ])
  const switchText = t('accounts.directory.switch', 'Switch')
  const rowActions =
    actions ??
    (active && onSelect && !selectDisabled ? (
      <AccountRowMoreMenu accountLabel={identity} reapply={{ disabled: !!selecting, onSelect }} />
    ) : null)
  const name = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <span
        className={cn(
          'min-w-0 text-sm font-medium',
          (renaming || (paused && !editing)) && 'opacity-60'
        )}
      >
        {title}
      </span>
      {renaming && !editing ? <LoadingSpinner className="size-3" /> : null}
      {active && <Badge variant="accountTag">{currentText}</Badge>}
      {tags}
      {typeof attention === 'string' ? (
        <AccountCardTag tone="attention">{attention}</AccountCardTag>
      ) : null}
    </span>
  )
  return (
    <div
      data-account-card=""
      data-saved-account={accountId}
      data-settings-row=""
      data-current={active || undefined}
      data-paused={paused || undefined}
      className={cn('@container relative min-w-0 py-2', orderHandle && 'pl-6')}
    >
      {orderHandle}
      <span role="status" className="sr-only">
        {active ? `${currentText} · ${identity}` : null}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 @max-[460px]:grid @max-[460px]:grid-cols-[minmax(0,1fr)_auto] @max-[460px]:gap-y-1">
        <div
          className={cn(
            'min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]',
            editing ? 'basis-full @max-[460px]:col-span-2' : '@max-[460px]:contents'
          )}
        >
          {withPausedBadge(
            info && !editing ? (
              <Popover>
                {withTitleHint(
                  <PopoverTrigger asChild>
                    <Button
                      type="button"
                      variant="link-quiet"
                      size="inlineInherit"
                      data-account-card-primary=""
                      className="h-auto min-w-0 max-w-full justify-start justify-self-start align-top whitespace-normal text-left"
                      aria-label={joinAccountDetails([
                        t('accounts.directory.details', 'Details'),
                        nameWithState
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
                  </PopoverTrigger>,
                  titleHint
                )}
                <PopoverContent
                  tone="panel"
                  align="start"
                  collisionPadding={8}
                  aria-label={identity}
                  className="w-80 max-w-[calc(100vw-1rem)]"
                >
                  <div className="scrollbar-sleek max-h-[var(--radix-popover-content-available-height)] space-y-3 overflow-y-auto p-4 text-xs [overflow-wrap:anywhere]">
                    <div className="font-medium">{identity}</div>
                    {info}
                  </div>
                </PopoverContent>
              </Popover>
            ) : (
              withTitleHint(
                <div
                  data-account-card-primary=""
                  tabIndex={titleHint ? 0 : -1}
                  {...(titleHint && {
                    role: 'group',
                    'aria-label': nameWithState,
                    className:
                      'w-fit max-w-full rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'
                  })}
                >
                  {name}
                </div>,
                titleHint
              )
            ),
            paused && !editing
          )}
          {detail ? (
            <div
              className={cn(
                'min-w-0 text-settings-detail @max-[460px]:col-span-2 [&_.truncate]:whitespace-normal',
                attention ? 'text-destructive' : 'text-muted-foreground',
                paused && 'opacity-60'
              )}
            >
              {detail}
            </div>
          ) : null}
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-1 @max-[460px]:contents">
          {usage ? (
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 empty:hidden @max-[460px]:col-span-2 @max-[460px]:justify-start">
              {usage}
            </div>
          ) : null}
          <div
            className={cn(
              'flex max-w-full flex-wrap items-center justify-end gap-2 empty:hidden',
              stackActions
                ? '@max-[460px]:col-span-2 @max-[460px]:justify-start @max-[250px]:gap-1'
                : '@max-[460px]:col-start-2',
              !editing && !stackActions && '@max-[460px]:row-start-1'
            )}
          >
            {active ? (
              <span aria-hidden="true" className="w-16 shrink-0 @max-[460px]:hidden" />
            ) : onSelect ? (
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
            ) : null}
            {rowActions}
            {onSelect && !rowActions ? (
              <span className="size-7 shrink-0" aria-hidden="true" />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}
