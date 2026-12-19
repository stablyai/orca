import { useRef, useState, type ReactNode } from 'react'
import { ChevronDown, RefreshCw, Search, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { Button } from '../../ui/button'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { SettingsHostBadge, settingsHostSentenceName } from '../host-scope/SettingsHostBadge'
import { useIsNarrowerThan } from '../../rail-page/use-is-narrower-than'
import { AddAccountMenu } from './add-account-menu'
import { ProviderStatusSummary } from './ProviderStatusSummary'
import { AccountFallbackSection } from './AccountFallbackSection'
import type { useAutomaticAccountSwitching } from './providers/AutomaticAccountSwitchingSetting'
import { AccountSwitchingBehavior, ProviderSettings } from './account-switching-behavior'
import { AccountQuery } from './account-filter'
import { ProviderDirectory } from './account-provider'
import { AccountRowActionButton } from './provider-account-list'
import { appStoreActions } from '@/store/actions'
import { HostAccountSignInPrompt } from './sign-in/HostAccountSignInPrompt'
import { CodexLoginLinkNotice } from './codex/CodexLoginLinkNotice'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

function revealHeader(group: HTMLElement | null, focus: boolean) {
  requestAnimationFrame(() => {
    const header = group?.querySelector<HTMLButtonElement>('[data-slot="collapsible-trigger"]')
    if (!header || !group) {
      return
    }
    if (focus) {
      header.focus({ preventScroll: true })
    }
    header.scrollIntoView({ block: 'nearest' })
    const transitions = group.parentElement
      ?.getAnimations({ subtree: true })
      .filter(
        (animation) =>
          animation instanceof CSSTransition &&
          animation.transitionProperty === 'grid-template-rows'
      )
    if (!transitions?.length) {
      return
    }
    const active = document.activeElement
    void Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
      if (document.activeElement === active && header.isConnected) {
        header.scrollIntoView({ block: 'nearest' })
      }
    })
  })
}

export function AccountDirectory({
  model,
  children,
  location,
  automaticSwitching
}: {
  model: AccountsPaneSectionModel
  children: ReactNode
  location?: ReactNode
  automaticSwitching: ReturnType<typeof useAutomaticAccountSwitching>
}) {
  const t = useTranslate()
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [selection, select] = useState<string | null | undefined>()
  const [all, setAll] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const narrow = useIsNarrowerThan(root, 576)
  const initial =
    model.visibleCodexAccounts.length || !model.visibleClaudeAccounts.length
      ? 'accounts-codex'
      : 'accounts-claude'
  const crowded =
    narrow && Math.max(model.visibleCodexAccounts.length, model.visibleClaudeAccounts.length) > 4
  const expanded = selection === undefined ? (crowded ? null : initial) : selection
  const reveal = (id: string | null, focus = false) => {
    const group = id && document.getElementById(id)
    if (group && group.hasAttribute('data-provider-setup')) {
      setAll(true)
    }
    select(id)
    setQuery('')
    if (group) {
      revealHeader(group, focus)
    }
  }
  const revealAddition = (id: string) => {
    if (model.searchQuery.trim()) {
      appStoreActions.setSettingsSearchQuery('')
    }
    reveal(id)
  }
  const controls = (id: string) => {
    const provider =
      id === 'accounts-codex'
        ? 'codex'
        : id === 'accounts-claude'
          ? 'claude'
          : id === 'accounts-antigravity'
            ? 'antigravity'
            : null
    if (!provider) {
      return null
    }
    return (
      <>
        {provider !== 'antigravity' && (
          <AddAccountMenu provider={provider} model={model} reveal={revealAddition} />
        )}
        <ProviderSettings provider={provider} model={model} />
      </>
    )
  }
  const searchingSettings = Boolean(model.searchQuery.trim())
  const filter = searchingSettings ? '' : query.trim()
  const clear = () => {
    setQuery('')
    input.current?.focus()
  }
  const usage = model.usageActions
  const label = t('accounts.directory.search', 'Search all providers and accounts')
  return (
    <div
      ref={root}
      className="@container/providers space-y-4"
      role="group"
      aria-label={t('accounts.directory.selected', 'Current accounts')}
    >
      <div className="flex flex-wrap items-center gap-3 pb-2">
        <h2 className="mr-auto flex min-w-0 flex-wrap items-center gap-2 text-2xl font-semibold leading-tight">
          {t('auto.components.settings.AccountsPane.94d351af4a', 'AI Accounts')}
          {model.isRemoteAccountScope && (
            <SettingsHostBadge
              hostName={model.remoteServerName}
              lines={[
                t(
                  'components.settings.accounts.hostBadgeShowing',
                  'Showing accounts from {{value0}}.',
                  {
                    value0: settingsHostSentenceName(model.remoteServerName, t)
                  }
                ),
                // A web client has no accounts of its own to keep.
                ...(isWebClientLocation()
                  ? []
                  : [
                      t(
                        'components.settings.accounts.hostBadgeLocalUnchanged',
                        'Accounts on this computer are unchanged.'
                      )
                    ])
              ]}
            />
          )}
        </h2>
        {!model.isRemoteAccountScope && (
          <span className="min-w-0 truncate text-settings-detail text-muted-foreground">
            {model.accountRuntime.label}
          </span>
        )}
      </div>
      {location}
      <ProviderStatusSummary model={model} />
      <AccountFallbackSection model={model} />
      <AccountSwitchingBehavior model={model} automaticSwitching={automaticSwitching} />
      {model.isRemoteAccountScope ? (
        <>
          <HostAccountSignInPrompt
            owner={model.accountOwner}
            provider="claude"
            hostLabel={model.accountRuntimeSentenceLabel}
          />
          <HostAccountSignInPrompt
            owner={model.accountOwner}
            provider="codex"
            hostLabel={model.accountRuntimeSentenceLabel}
          />
        </>
      ) : (
        <CodexLoginLinkNotice />
      )}
      {!searchingSettings && (
        <div className="flex items-center gap-2">
          <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-input/30 pl-2.5 pr-1 text-muted-foreground focus-within:ring-2 focus-within:ring-ring/50">
            <Search className="size-3.5 shrink-0" />
            <ImeInput
              ref={input}
              placeholder={narrow ? t('accounts.directory.searchShort', 'Search accounts') : label}
              aria-label={label}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault()
                  event.stopPropagation()
                  clear()
                }
              }}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            {query && (
              <AccountRowActionButton
                icon={<X />}
                label={t('accounts.search.clear', 'Clear search')}
                onClick={clear}
              />
            )}
          </div>
          {usage && (
            <AccountRowActionButton
              icon={<RefreshCw className="size-3.5" />}
              label={t('accounts.directory.refresh', 'Refresh Claude and Codex usage')}
              pending={usage.refreshingClaude || usage.refreshingCodex}
              disabled={model.wslCapabilitiesLoading || model.accountRuntimeUnavailable}
              onClick={() => {
                usage.refreshCodex()
                usage.refreshClaude()
              }}
            />
          )}
        </div>
      )}
      <AccountQuery value={filter}>
        <ProviderDirectory value={{ expanded, reveal, all, searchingSettings, controls }}>
          <SettingsGroup bodyRef={body} className="not-has-[[data-provider-result]]:hidden">
            {children}
            {!filter && !searchingSettings && (
              <div className="-mx-5 hidden border-t border-border [[data-settings-group-body]:has(>[data-provider-setup])>&]:block">
                <Button
                  variant="ghost-muted-inset"
                  size="inline"
                  className="h-11 w-full justify-between"
                  aria-expanded={all}
                  onClick={() => {
                    setAll(!all)
                    if (!all) {
                      revealHeader(
                        body.current?.querySelector<HTMLElement>('[data-provider-setup]') ?? null,
                        true
                      )
                    } else if (
                      expanded &&
                      document.getElementById(expanded)?.hasAttribute('data-provider-setup')
                    ) {
                      reveal(null)
                    }
                  }}
                >
                  <span className="ml-5">{t('accounts.directory.more', 'More providers')}</span>
                  <ChevronDown className="mr-6.5 motion-safe:transition-transform motion-safe:duration-200 [[aria-expanded=true]>&]:rotate-180" />
                </Button>
              </div>
            )}
          </SettingsGroup>
          {filter && (
            <div
              role="status"
              className="hidden flex-col items-center gap-2 py-4 text-sm text-muted-foreground [[data-settings-group]:not(:has([data-provider-result]))+&]:flex"
            >
              {t('accounts.search.noMatches', 'No accounts match “{{value0}}”', { value0: filter })}
              <Button variant="outline" size="toolbar" onClick={clear}>
                {t('accounts.search.clearButton', 'Clear')}
              </Button>
            </div>
          )}
        </ProviderDirectory>
      </AccountQuery>
    </div>
  )
}
