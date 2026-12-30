import { ArrowLeft, ChevronRight, X, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export function ImportHeader({
  title,
  description,
  back,
  busy
}: {
  title: string
  description: string
  back?: () => void
  busy?: boolean
}) {
  const t = useTranslate()
  const backLabel = t('browser.import.back', 'Back')
  const closeLabel = t('auto.components.ui.dialog.f26c4baeda', 'Close')
  return (
    <div className="flex items-start gap-2 pt-4.5 pr-4 pl-5 max-[420px]:pl-4">
      {back && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="icon-toolbar"
              className="-mt-0.75 -ml-1.5"
              onClick={back}
              aria-label={backLabel}
            >
              <ArrowLeft />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {backLabel}
          </TooltipContent>
        </Tooltip>
      )}
      <div className="scrollbar-sleek max-h-[35dvh] min-w-0 flex-1 overflow-y-auto overscroll-contain wrap-anywhere">
        <DialogHeader>
          <DialogTitle size="step" tabIndex={-1} aria-live="polite">
            {title}
          </DialogTitle>
          <DialogDescription size="step">{description}</DialogDescription>
        </DialogHeader>
      </div>
      {!busy && (
        <Tooltip>
          <TooltipTrigger asChild>
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost-muted-inset"
                size="icon-toolbar"
                className="-mt-0.75 -mr-0.5"
                aria-label={closeLabel}
              >
                <X />
              </Button>
            </DialogClose>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {closeLabel}
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}

export function ImportBody({ children }: { children: React.ReactNode }) {
  return (
    <div className="scrollbar-sleek min-h-0 overflow-y-auto overscroll-contain px-3 py-3.5 text-sm leading-5 max-[420px]:px-2">
      {children}
    </div>
  )
}

export function ImportPolicyNotice() {
  const t = useTranslate()
  return (
    <p role="status" className="px-2 text-xs text-muted-foreground">
      {t(
        'browser.cookieImport.errors.blockedByTeamPolicy',
        'Cookie import is turned off by your team.'
      )}
    </p>
  )
}

export function ImportLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mt-3.5 mb-0.5 px-2 text-xs leading-5 font-medium text-muted-foreground first:mt-0">
      {children}
    </h3>
  )
}

export function ImportNote({
  icon: Icon,
  children
}: {
  icon: LucideIcon
  children: React.ReactNode
}) {
  return (
    <p className="mx-2 mt-2 flex gap-3 border-t pt-3 text-xs leading-4.5 text-muted-foreground [&+p]:border-t-0 [&+p]:pt-0">
      <Icon aria-hidden className="mx-px mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </p>
  )
}

export function ImportAddress({
  firefox = false,
  compact = false
}: {
  firefox?: boolean
  compact?: boolean
}) {
  const t = useTranslate()
  const address = firefox ? 'about:support' : 'chrome://version'
  return (
    <CopyTextButton
      text={address}
      aria-label={t('browser.import.folder.copyAddress', 'Copy {{address}}', { address })}
      showLabel
      label={address}
      size="code-chip"
      variant="code-chip"
      className={cn('flex-row-reverse select-text', compact && 'h-5 align-baseline')}
    />
  )
}

export function SourceRow({
  icon,
  name,
  aside,
  detail,
  compact,
  initial,
  disabled,
  onChoose,
  oneLine,
  error
}: {
  icon: React.ReactNode
  name: string
  aside?: string
  detail?: string
  compact?: boolean
  initial?: boolean
  disabled?: boolean
  onChoose: () => void
  oneLine?: boolean
  error?: boolean
}) {
  return (
    <li>
      <Button
        type="button"
        variant="ghost-inset"
        size="choice-row"
        disabled={disabled}
        onClick={onChoose}
        aria-label={[name, aside, detail].filter(Boolean).join(' ')}
        data-import-row=""
        data-import-focus={initial || undefined}
        className={cn('group', compact && 'min-h-11')}
      >
        <span className="grid size-6 shrink-0 place-items-center text-muted-foreground" aria-hidden>
          {icon}
        </span>
        <span className="min-w-0 flex-1 wrap-anywhere">
          <span className={cn('block', compact && 'flex items-baseline gap-2')}>
            <span className={cn('font-medium', compact && 'line-clamp-2 min-w-0')}>{name}</span>
            {aside && (
              <span
                className={cn(
                  'text-muted-foreground',
                  compact ? 'max-w-[45%] shrink-0 truncate' : 'ml-2'
                )}
              >
                {aside}
              </span>
            )}
          </span>
          {detail && (
            <span
              className={cn(
                'block text-xs leading-4.25 text-muted-foreground',
                oneLine && 'truncate',
                error && 'text-destructive'
              )}
            >
              {detail}
            </span>
          )}
        </span>
        <ChevronRight
          aria-hidden
          className="size-4 text-muted-foreground opacity-55 group-hover:opacity-100"
        />
      </Button>
      {error !== undefined && (
        <span role="alert" className="sr-only">
          {error ? detail : null}
        </span>
      )}
    </li>
  )
}

export function moveSourceFocus(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
    return
  }
  if (event.nativeEvent.isComposing || !(event.target instanceof HTMLButtonElement)) {
    return
  }
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-import-row]:enabled')
  )
  const index = rows.indexOf(event.target)
  if (index === -1) {
    return
  }
  event.preventDefault()
  rows[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus()
}
