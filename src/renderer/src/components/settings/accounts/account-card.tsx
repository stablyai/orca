import { AccountRowMoreMenu } from './account-row-more-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { LoadingSpinner } from '../../ui/LoadingSpinner'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { returnFocusToCard } from './account-card-focus'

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

/** Stands in for account cards while they load. */
export function AccountCardPlaceholder({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return <div className="py-2 text-xs text-muted-foreground">{children}</div>
}

export function AccountCard({
  title,
  label,
  orderHandle,
  tags,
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
  title: React.ReactNode
  label?: string
  orderHandle?: React.ReactNode
  tags?: React.ReactNode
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
  const switchText = t('accounts.directory.use', 'Use')
  const selectable = Boolean(onSelect) && !active && !selectDisabled && !selecting && !editing
  const rowActions =
    actions ??
    (active && onSelect && !selectDisabled ? (
      <AccountRowMoreMenu accountLabel={identity} reapply={{ disabled: !!selecting, onSelect }} />
    ) : null)
  const name = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <span className={cn('min-w-0 text-sm font-medium', renaming && 'opacity-60')}>{title}</span>
      {renaming && !editing ? <LoadingSpinner className="size-3" /> : null}
      {tags}
      {paused ? (
        <span className="text-xs text-muted-foreground">
          {t('auto.components.automations.AutomationsPage.paused', 'Paused')}
        </span>
      ) : null}
      {typeof attention === 'string' ? (
        <AccountCardTag tone="attention">{attention}</AccountCardTag>
      ) : null}
    </span>
  )
  return (
    <div
      data-account-card=""
      data-settings-row=""
      data-current={active || undefined}
      className={cn(
        // Every row keeps the dot/handle slot so names line up under the provider name.
        'group/card @container relative -mr-2 -ml-2 min-w-0 rounded-md py-2 pr-2 pl-8 @min-[440px]/providers:-ml-8',
        active && 'bg-accent',
        selectable && 'cursor-pointer can-hover:hover:bg-accent/50'
      )}
      onClick={(event) => {
        const target = event.target
        // Row clicks switch; controls inside the row and portaled menus keep their own clicks.
        if (
          selectable &&
          target instanceof Element &&
          event.currentTarget.contains(target) &&
          !target.closest('button,a,input')
        ) {
          onSelect?.()
        }
      }}
    >
      {active && (
        <span
          aria-hidden="true"
          className={cn(
            'absolute top-3.5 left-3 size-1.5 rounded-full bg-status-success',
            // The reorder handle shares this slot; it shows on hover, focus, and touch.
            orderHandle &&
              'hidden can-hover:block can-hover:group-hover/account-row:hidden can-hover:group-has-[:focus-visible]/account-row:hidden'
          )}
        />
      )}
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
          {info && !editing ? (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="link-quiet"
                  size="inlineInherit"
                  data-account-card-primary=""
                  className="h-auto min-w-0 max-w-full justify-start justify-self-start align-top whitespace-normal text-left"
                  aria-label={`${t('accounts.directory.details', 'Details')} · ${identity}`}
                >
                  {name}
                </Button>
              </PopoverTrigger>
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
            <div data-account-card-primary="" tabIndex={-1}>
              {name}
            </div>
          )}
          {detail ? (
            <div
              className={cn(
                'min-w-0 text-settings-detail @max-[460px]:col-span-2 [&_.truncate]:whitespace-normal',
                attention ? 'text-destructive' : 'text-muted-foreground'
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
              <span
                aria-hidden="true"
                className="w-12 shrink-0 @max-[460px]:hidden can-hover:min-[641px]:hidden"
              />
            ) : onSelect ? (
              // Desktop shows Use as a pill over the row's right edge on hover, so rows at rest
              // reserve only the … menu; touch and narrow screens keep it in the row.
              <span className="flex w-12 shrink-0 justify-end transition-opacity can-hover:min-[641px]:absolute can-hover:min-[641px]:top-1/2 can-hover:min-[641px]:right-10 can-hover:min-[641px]:w-auto can-hover:min-[641px]:-translate-y-1/2 can-hover:min-[641px]:rounded-r-md can-hover:min-[641px]:bg-linear-to-r can-hover:min-[641px]:from-transparent can-hover:min-[641px]:via-accent can-hover:min-[641px]:via-40% can-hover:min-[641px]:to-accent can-hover:min-[641px]:pl-8 can-hover:min-[641px]:opacity-0 can-hover:min-[641px]:group-hover/card:opacity-100 can-hover:min-[641px]:focus-within:opacity-100">
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="xs"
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
                  className="relative"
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
