import { createContext, useContext, useId, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight, CircleAlert, Laptop, Loader2, Plus, RefreshCw, Server } from 'lucide-react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { ProviderHostScope } from '../../provider-accounts/provider-account-scope'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useSettingsTargetReveal } from '../section-layout/settings-target-highlight'

const AccordionContext = createContext<{
  current: string | null
  select: (id: string | null) => void
} | null>(null)

export function ProviderAccordion({
  children,
  searching
}: {
  children: ReactNode
  searching: boolean
}): React.JSX.Element {
  const [current, select] = useState<string | null>(null)
  const value = useMemo(() => (searching ? null : { current, select }), [current, searching])
  return <AccordionContext.Provider value={value}>{children}</AccordionContext.Provider>
}

export function ProviderHostContext({
  scope,
  localLabel
}: {
  scope: ProviderHostScope | null
  localLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p className="flex items-center gap-2 text-settings-detail text-muted-foreground">
      {scope ? <Server className="size-4 shrink-0" /> : <Laptop className="size-4 shrink-0" />}
      {scope && !isWebClientLocation() ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="truncate" tabIndex={0}>
              {scope.label}
            </span>
          </TooltipTrigger>
          <TooltipContent>{scope.description}</TooltipContent>
        </Tooltip>
      ) : (
        <span className="truncate">{scope?.label ?? localLabel}</span>
      )}
      <span aria-hidden>·</span>
      {t('accounts.newLaunches', 'Selection applies to new launches')}
    </p>
  )
}

export function ProviderGroup({
  title,
  sections
}: {
  title: string
  sections: (React.JSX.Element | null)[]
}): React.JSX.Element | null {
  if (!sections.some(Boolean)) {
    return null
  }
  return (
    <section className="space-y-2">
      <h3 className="text-settings-detail font-medium text-muted-foreground">{title}</h3>
      {sections}
    </section>
  )
}

export function ProviderRefresh({
  busy,
  onRefresh,
  label
}: {
  busy: boolean
  onRefresh: () => void
  label: string
}): React.JSX.Element {
  const accordion = useContext(AccordionContext)
  if (!accordion) {
    return (
      <Button variant="ghost" size="xs" disabled={busy} onClick={onRefresh}>
        {label}
      </Button>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={label}
          disabled={busy}
          onClick={onRefresh}
        >
          {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function ProviderSection({
  id,
  title,
  icon,
  status,
  error,
  action,
  add,
  children
}: {
  id: string
  title: string
  icon: ReactNode
  status: string
  error?: string | null
  action?: ReactNode | ((expand: () => void) => ReactNode)
  add?: {
    disabled?: boolean
    pending?: boolean
    onClick?: () => void
  }
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const accordion = useContext(AccordionContext)
  const open = !accordion || accordion.current === id
  const expand = () => accordion?.select(id)
  const showAdd = add && (add.onClick !== undefined || !open)
  const ref = useSettingsTargetReveal<HTMLElement>(expand)
  const bodyId = useId()
  return (
    <section
      ref={ref}
      id={id}
      data-settings-group=""
      className="scroll-mt-6 rounded-xl bg-foreground/5 px-4"
    >
      <div className="relative flex min-h-16 items-center gap-2 pr-6">
        <button
          type="button"
          disabled={!accordion}
          aria-expanded={accordion ? open : undefined}
          aria-controls={bodyId}
          onClick={() => accordion?.select(open ? null : id)}
          className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring"
        >
          <span className="grid size-5 shrink-0 place-items-center">{icon}</span>
          <span className="min-w-0">
            <span
              data-settings-group-heading=""
              className="block text-sm font-semibold wrap-anywhere"
            >
              {title}
            </span>
            {!open && (
              <span
                className={cn(
                  'flex items-center gap-1 text-settings-detail',
                  error ? 'text-destructive' : 'text-muted-foreground'
                )}
              >
                {error && <CircleAlert className="size-3.5 shrink-0" />}
                <span className="truncate">{error || status}</span>
              </span>
            )}
          </span>
          {accordion && (
            <ChevronRight
              aria-hidden
              className={cn('absolute right-0 size-4 text-muted-foreground', open && 'rotate-90')}
            />
          )}
        </button>
        {action || showAdd ? (
          <div className="relative flex shrink-0 items-center gap-1.5">
            {typeof action === 'function' ? action(expand) : action}
            {showAdd && (
              <Button
                variant="secondary"
                size="xs"
                disabled={add.disabled}
                aria-label={t('accounts.addProvider', 'Add {{provider}} account', {
                  provider: title
                })}
                onClick={() => {
                  expand()
                  add.onClick?.()
                }}
              >
                {add.pending ? <Loader2 className="animate-spin" /> : <Plus />}
                {t('accounts.add', 'Add')}
              </Button>
            )}
          </div>
        ) : null}
      </div>
      <Collapse open={open} id={bodyId} keepMounted>
        <div className="pb-3 [&_[data-settings-group-disclosure]]:border-0">{children}</div>
      </Collapse>
    </section>
  )
}
