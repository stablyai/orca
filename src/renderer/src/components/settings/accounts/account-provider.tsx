import { createContext, useContext, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Collapse } from '../../ui/collapse'
import { Collapsible, CollapsibleTrigger } from '../../ui/collapsible'
import { SettingsGroup, SETTINGS_GROUP_BLEED_CLASS } from '../section-layout/SettingsGroup'
import { useSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AccountUsageSummary } from './account-card-usage'
import { ProviderName, useAccountFilter } from './account-filter'
export { useAccountFilter }

export const ProviderDirectory = createContext<{
  expanded: string | null
  reveal: (id: string | null) => void
  all: boolean
  searchingSettings: boolean
} | null>(null)

export function AccountProvider({
  id,
  name,
  title,
  current,
  count,
  limits,
  usageOnly = false,
  configured = !usageOnly,
  matches,
  description,
  action,
  children
}: {
  id: string
  name: string
  title: ReactNode
  current?: string | null
  count?: number
  limits?: ProviderRateLimits | null
  usageOnly?: boolean
  configured?: boolean
  matches?: boolean
  description?: ReactNode
  action?: ReactNode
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
  const visible = !query || (matches ?? match())
  const listed = !setup || directory.all || open
  const panelId = `${id}-details`
  const summary = usageOnly
    ? t('accounts.directory.usageOnly', 'Usage only')
    : open && !query && id === 'accounts-codex'
      ? t('accounts.directory.scope', 'For new sessions')
      : current
  const header = (
    <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1 @min-[475px]/providers:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
      <span className="col-span-2 flex min-w-0 items-center gap-2 @min-[475px]/providers:col-span-1">
        <span className="min-w-0 font-semibold text-settings-heading [overflow-wrap:anywhere]">
          {title}
        </span>
        {count !== undefined && (
          <span className="text-xs font-normal text-muted-foreground tabular-nums">{count}</span>
        )}
      </span>
      {summary && (
        <span className="col-start-1 row-start-2 min-w-0 max-w-full truncate text-settings-detail font-normal text-muted-foreground @min-[475px]/providers:col-start-2 @min-[475px]/providers:row-start-1 @min-[475px]/providers:max-w-48">
          {summary}
        </span>
      )}
      {!open && limits && (
        <span className="col-span-2 col-start-2 row-start-2 flex min-w-0 justify-end font-normal text-muted-foreground @min-[475px]/providers:col-span-1 @min-[475px]/providers:col-start-3 @min-[475px]/providers:row-start-1 @min-[475px]/providers:ml-2">
          <AccountUsageSummary limits={limits} />
        </span>
      )}
      {!searching && (
        <ChevronDown className="col-start-3 row-start-1 size-4 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200 group-data-[state=open]:rotate-180 @min-[475px]/providers:col-start-4" />
      )}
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
        <div className="px-5">
          <div className="border-t border-border">
            {searching ? (
              <h3 className="flex min-h-12 items-center gap-2 py-3">{header}</h3>
            ) : (
              <div className={SETTINGS_GROUP_BLEED_CLASS}>
                <CollapsibleTrigger
                  variant="full-bleed-row"
                  aria-controls={panelId}
                  className="min-h-12 @max-[475px]/providers:min-h-16"
                >
                  <span className="flex min-w-0 flex-1 px-5">{header}</span>
                </CollapsibleTrigger>
              </div>
            )}
            <Collapse id={panelId} open={open} keepMounted>
              <div className="@min-[440px]/providers:pl-6">
                {(description || action) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-settings-detail text-muted-foreground">
                    {description && <div className="min-w-0 flex-1 basis-60">{description}</div>}
                    {action}
                  </div>
                )}
                <ProviderName value={name}>{children}</ProviderName>
              </div>
            </Collapse>
          </div>
        </div>
      </Collapse>
    </Collapsible>
  )
}
