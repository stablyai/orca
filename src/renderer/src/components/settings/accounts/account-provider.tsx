import { createContext, useContext, type ReactNode } from 'react'
import { ChevronDown, UsersRound } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Collapse } from '../../ui/collapse'
import { Collapsible, CollapsibleTrigger } from '../../ui/collapsible'
import { SettingsGroup, SETTINGS_GROUP_BLEED_CLASS } from '../section-layout/SettingsGroup'
import { useSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AccountSignInTransition } from './sign-in/AccountSignInTransition'
import type { AccountSetupStatus } from './account-agent-availability'
import { AccountUsageSummary } from './account-card-usage'
import { ProviderName, useAccountFilter } from './account-filter'
export { useAccountFilter }

export const ProviderDirectory = createContext<{
  expanded: string | null
  reveal: (id: string | null) => void
  all: boolean
  searchingSettings: boolean
  controls: (id: string) => ReactNode
  signIn: (id: string) => ReactNode
  revealAddition: (id: string) => void
} | null>(null)

export function AccountProvider({
  id,
  name,
  title,
  searchTitle,
  current,
  count,
  matchedCount,
  limits,
  usageOnly = false,
  configured = !usageOnly,
  setupStatus,
  matches,
  description,
  action,
  headerAction,
  signIn,
  finishingSignIn,
  children
}: {
  id: string
  name: string
  title: ReactNode
  searchTitle?: string
  current?: string | null
  count?: number
  matchedCount?: number
  limits?: ProviderRateLimits | null
  usageOnly?: boolean
  configured?: boolean
  setupStatus?: AccountSetupStatus
  matches?: boolean
  description?: ReactNode
  action?: ReactNode
  headerAction?: ReactNode
  signIn?: ReactNode
  finishingSignIn?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const directory = useContext(ProviderDirectory)
  const { query, match } = useAccountFilter(name)
  const reveal = useSettingsTargetReveal<HTMLDivElement>(() => directory?.reveal(id))
  const t = useTranslate()
  if (!directory) {
    return (
      <SettingsGroup id={id} title={title} description={description} action={action}>
        {signIn}
        {children}
      </SettingsGroup>
    )
  }
  const searching = Boolean(query || directory.searchingSettings)
  const open = searching || directory.expanded === id
  const setup = Boolean(setupStatus) || (!configured && !limits?.updatedAt)
  const visible = !query || (setupStatus ? match() : Boolean(matchedCount) || (matches ?? match()))
  const listed = !setup || directory.all || open
  const panelId = `${id}-details`
  const summary = usageOnly ? t('accounts.directory.usageOnly', 'Usage only') : current
  const header = (
    <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(0,auto)] items-center gap-x-3 gap-y-1 @min-[596px]/providers:grid-cols-[minmax(10rem,1fr)_minmax(0,1fr)_12rem_6.25rem]">
      <span className="col-span-2 col-start-1 row-start-1 mr-6 flex min-h-10 min-w-0 items-center gap-2 @max-[596px]/providers:group-has-[[data-provider-actions]_button]/provider:mr-15 @max-[596px]/providers:group-has-[[data-provider-actions]_button~button]/provider:mr-24 @max-[250px]/providers:group-has-[[data-provider-actions]_button~button]/provider:mr-20 @max-[250px]/providers:-ml-3 @max-[250px]/providers:gap-1 @min-[596px]/providers:col-span-1 @min-[596px]/providers:mr-0">
        <span className="min-w-0 font-semibold text-settings-heading [overflow-wrap:anywhere]">
          {title}
        </span>
        {count !== undefined && (
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground tabular-nums">
            <UsersRound
              className={query ? 'size-3 @max-[250px]/providers:hidden' : 'size-3'}
              aria-hidden="true"
            />
            <span aria-hidden={query ? true : undefined}>
              {query && matchedCount !== undefined ? `${matchedCount}/${count}` : count}
            </span>
            <span role="status" aria-atomic="true" className="sr-only">
              {query && matchedCount !== undefined
                ? `${name} · ${t('accounts.search.resultsStatus', '{{value0}} of {{value1}} accounts', { value0: matchedCount, value1: count })}`
                : null}
            </span>
          </span>
        )}
      </span>
      {!open && !setupStatus && summary && (
        <span className="col-start-1 row-start-2 min-w-0 @max-[340px]/providers:col-span-2 line-clamp-2 wrap-anywhere text-settings-detail font-normal @min-[596px]/providers:col-start-2 @min-[596px]/providers:row-start-1">
          <span className={usageOnly ? 'text-muted-foreground' : 'font-medium text-foreground'}>
            {summary}
          </span>
        </span>
      )}
      {!open && !setupStatus && limits && (
        <span className="col-start-2 row-start-2 flex min-w-0 justify-end @max-[340px]/providers:col-span-2 @max-[340px]/providers:col-start-1 @max-[340px]/providers:row-start-3 @max-[340px]/providers:justify-start font-normal text-muted-foreground @min-[596px]/providers:col-start-3 @min-[596px]/providers:row-start-1">
          <AccountUsageSummary limits={limits} />
        </span>
      )}
      <span className="col-start-2 row-start-1 flex w-24 justify-end justify-self-end pr-1.5 @max-[250px]/providers:-mr-3 @min-[596px]/providers:col-start-4">
        {!searching && (
          <ChevronDown className="size-4 text-muted-foreground motion-safe:transition-transform motion-safe:duration-200 group-data-[state=open]:rotate-180" />
        )}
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
        <div className="px-5">
          <div className="border-t border-border">
            <div className="group/provider relative">
              {searching ? (
                <h3 className="flex min-h-14 items-center gap-2 py-2">{header}</h3>
              ) : (
                <div className={SETTINGS_GROUP_BLEED_CLASS}>
                  <CollapsibleTrigger
                    variant="full-bleed-row"
                    aria-controls={panelId}
                    className="min-h-14"
                  >
                    <span className="flex min-w-0 flex-1 px-5">{header}</span>
                  </CollapsibleTrigger>
                </div>
              )}
              <div
                data-provider-actions
                className="absolute right-8 top-3 flex items-center gap-1 @max-[250px]/providers:right-5 @max-[250px]/providers:gap-0 empty:hidden @min-[596px]/providers:top-1/2 @min-[596px]/providers:-translate-y-1/2"
              >
                {headerAction}
                {directory.controls(id)}
              </div>
            </div>
            <Collapse id={panelId} open={open} keepMounted>
              <div data-settings-search-title={searchTitle} className="@min-[440px]/providers:pl-6">
                <AccountSignInTransition
                  form={signIn ?? directory.signIn(id)}
                  open={open && visible}
                  finishing={finishingSignIn}
                >
                  {(description || action) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-3 text-settings-detail text-muted-foreground">
                      {description && <div className="min-w-0 flex-1 basis-60">{description}</div>}
                      {action}
                    </div>
                  )}
                  {setupStatus ? (
                    <p className="py-2 text-settings-detail text-muted-foreground">
                      {setupStatus === 'checking'
                        ? t('accounts.directory.loading', 'Loading accounts…')
                        : t(
                            'agentPicker.agentNotInstalledOnHost',
                            "{{agent}} isn't installed on this host.",
                            { agent: name }
                          )}
                    </p>
                  ) : (
                    <ProviderName value={name}>{children}</ProviderName>
                  )}
                </AccountSignInTransition>
              </div>
            </Collapse>
          </div>
        </div>
      </Collapse>
    </Collapsible>
  )
}
