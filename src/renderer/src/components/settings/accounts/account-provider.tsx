import { createContext, useContext, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { Collapse } from '../../ui/collapse'
import { Collapsible, CollapsibleTrigger } from '../../ui/collapsible'
import { SettingsGroup, SETTINGS_GROUP_BLEED_CLASS } from '../section-layout/SettingsGroup'
import { useSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AccountUsageReadout } from './account-usage-readout'
import { ProviderName, useAccountFilter } from './account-filter'
export { useAccountFilter }

export const ProviderDirectory = createContext<{
  expanded: string | null
  reveal: (id: string | null) => void
  all: boolean
  searchingSettings: boolean
  settings: (id: string) => ReactNode
  add: (id: string) => ReactNode
} | null>(null)

/** True where an add trigger stands in for an empty account list rather than the footer. */
export const AddAccountRow = createContext(false)

export function AccountProvider({
  id,
  name,
  title,
  current,
  count,
  matchedCount,
  limits,
  usageOnly = false,
  configured = !usageOnly,
  matches,
  description,
  action,
  headerAction,
  children
}: {
  id: string
  name: string
  title: ReactNode
  current?: string | null
  count?: number
  matchedCount?: number
  limits?: ProviderRateLimits | null
  /** 'key' when usage comes from a saved API key rather than the system CLI login. */
  usageOnly?: boolean | 'key'
  configured?: boolean
  matches?: boolean
  description?: ReactNode
  action?: ReactNode
  headerAction?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const directory = useContext(ProviderDirectory)
  const { query, match } = useAccountFilter(name)
  const reveal = useSettingsTargetReveal<HTMLDivElement>(() => directory?.reveal(id))
  const t = useTranslate()
  if (!directory) {
    return (
      <SettingsGroup id={id} title={title} description={description} action={action}>
        {children}
      </SettingsGroup>
    )
  }
  const searching = Boolean(query || directory.searchingSettings)
  const open = searching || directory.expanded === id
  const setup = !configured && !limits?.updatedAt
  const visible = !query || Boolean(matchedCount) || (matches ?? match())
  const listed = !setup || directory.all || open
  const panelId = `${id}-details`
  const summary = !usageOnly
    ? current
    : usageOnly !== 'key'
      ? t('accounts.directory.systemCli', 'System CLI')
      : configured
        ? t('accounts.directory.apiKey', 'API key')
        : t('accounts.directory.notConnected', 'Not connected')
  const matched =
    query && matchedCount !== undefined && count !== undefined
      ? t('accounts.search.resultsStatus', '{{value0}} of {{value1}} accounts', {
          value0: matchedCount,
          value1: count
        })
      : null
  const accounts =
    matched ??
    (count && count > 1
      ? t('accounts.directory.accountCount', '{{value0}} accounts', { value0: count })
      : null)
  const empty = count === 0 && !query
  const add = directory.add(id) ?? headerAction
  const header = (
    <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 @min-[596px]/providers:grid-cols-[12rem_minmax(0,1fr)_auto]">
      <span className="min-w-0 truncate font-semibold text-settings-heading">{title}</span>
      <span
        className={cn(
          'col-start-1 row-start-2 flex min-w-0 text-settings-detail font-normal @min-[596px]/providers:col-start-2 @min-[596px]/providers:row-start-1',
          usageOnly || (!current && !open) ? 'text-muted-foreground' : 'text-foreground'
        )}
      >
        {!open && summary && <span className="truncate">{summary}</span>}
        {accounts && (
          <span className="shrink-0 whitespace-pre text-muted-foreground">
            {!open && summary ? ' · ' : ''}
            {accounts}
          </span>
        )}
      </span>
      <span className="col-start-2 row-start-1 flex min-w-0 justify-end font-normal @min-[596px]/providers:col-start-3">
        {!open && limits && <AccountUsageReadout limits={limits} />}
      </span>
      <span role="status" aria-atomic="true" className="sr-only">
        {matched && `${name} · ${matched}`}
      </span>
    </span>
  )
  return (
    <Collapsible
      ref={reveal}
      id={id}
      open={open}
      onOpenChange={(next) => directory.reveal(next ? id : null)}
      data-provider-result={visible ? '' : undefined}
      data-provider-setup={setup ? '' : undefined}
      hidden={!visible}
      className="scroll-mt-6"
    >
      <Collapse open={listed} keepMounted className="-mx-5">
        <div
          className={cn(
            'px-5 [&_[data-settings-row]]:border-t-transparent!',
            open && !searching && 'bg-muted/40'
          )}
        >
          {searching ? (
            <h3 className="flex min-h-12 items-center gap-2 py-2">{header}</h3>
          ) : (
            <div className={SETTINGS_GROUP_BLEED_CLASS}>
              <CollapsibleTrigger
                variant="full-bleed-row"
                aria-controls={panelId}
                className="min-h-12"
              >
                <span className="flex min-w-0 flex-1 items-center gap-3 px-5">
                  {header}
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200 group-data-[state=open]:rotate-180" />
                </span>
              </CollapsibleTrigger>
            </div>
          )}
          <Collapse id={panelId} open={open} keepMounted>
            <div className="pb-3 @min-[440px]/providers:pl-6">
              {(description || action) && (
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-settings-detail text-muted-foreground">
                  {description && <div className="min-w-0 flex-1 basis-60">{description}</div>}
                  {action}
                </div>
              )}
              <ProviderName value={name}>{children}</ProviderName>
              {empty && add && (
                <div className="@max-[440px]/providers:pl-6">
                  <AddAccountRow value>{add}</AddAccountRow>
                </div>
              )}
              <div className="flex items-center gap-2 pt-1 empty:hidden @max-[440px]/providers:pl-6">
                {directory.settings(id)}
                {!empty && add}
              </div>
            </div>
          </Collapse>
        </div>
      </Collapse>
    </Collapsible>
  )
}
