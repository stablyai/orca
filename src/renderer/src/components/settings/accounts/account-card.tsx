import { Check } from 'lucide-react'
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
  onSelect?: () => void
  selecting?: boolean
  selectDisabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const identity = label ?? (typeof title === 'string' ? title : '')
  const currentText = t('accounts.directory.current', 'Current')
  const switchText = t('accounts.directory.switch', 'Switch')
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
      className={cn('@container relative min-w-0 py-2', orderHandle && 'pl-6')}
    >
      {orderHandle}
      <span role="status" className="sr-only">
        {active ? `${currentText} · ${identity}` : null}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <div
          className={cn(
            'min-w-0 flex-1 basis-36 [overflow-wrap:anywhere]',
            editing && 'basis-full'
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
                  className="h-auto max-w-full justify-start align-top whitespace-normal text-left"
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
                'min-w-0 text-settings-detail [&_.truncate]:whitespace-normal',
                attention ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {detail}
            </div>
          ) : null}
        </div>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-1 @max-[420px]:w-full @max-[236px]:gap-x-1">
          {usage ? (
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 empty:hidden @max-[420px]:mr-auto">
              {usage}
            </div>
          ) : null}
          <div className="flex max-w-full flex-wrap items-center justify-end gap-2 empty:hidden">
            {active ? (
              <span className="inline-flex min-h-7 min-w-16 items-center justify-center gap-1 text-xs font-medium">
                <Check className="size-3.5" aria-hidden="true" />
                {currentText}
              </span>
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
            {actions}
            {onSelect && !actions ? <span className="size-7 shrink-0" aria-hidden="true" /> : null}
          </div>
        </div>
      </div>
    </div>
  )
}
