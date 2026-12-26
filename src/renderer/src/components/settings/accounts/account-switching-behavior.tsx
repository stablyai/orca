import { useCallback, useRef, useState } from 'react'
import { useSettingsTargetReveal } from '../section-layout/settings-target-highlight'
import { getCodexAccountDisplayDetail } from '../../../../../shared/agent-accounts/codex-account-display-label'
import { getClaudeAccountOrganizationLabel } from '@/lib/provider-accounts/claude-account-label'
import { joinAccountDetails } from './scope/accounts-pane-runtime'
import { SlidersHorizontal } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { getProviderAccountRuntime } from '../../provider-accounts/provider-account-visibility'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { matchesSettingsSearch } from '../search/settings-search'
import type { AccountsPaneSectionModel } from './accounts-pane-types'
import {
  AutomaticAccountSwitchingSetting,
  type useAutomaticAccountSwitching
} from './providers/AutomaticAccountSwitchingSetting'
import { SettingsGroup, SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import {
  ClaudeOAuthUsageSetting,
  type ClaudeOAuthUsageFocusState
} from './claude/claude-oauth-usage-setting'
import { RunningSessionSwitchSetting } from './running-session-switch-setting'
import {
  claudeAccountSwitchCopy,
  antigravityAccountSwitchCopy
} from '@/lib/provider-accounts/account-switch-copy'
import { Button } from '../../ui/button'
import { Switch } from '../../ui/switch'
import { Tooltip, TooltipTrigger, TooltipContent } from '../../ui/tooltip'
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogClose
} from '../../ui/dialog'

export function AccountSwitchingBehavior({
  model,
  automaticSwitching
}: {
  model: AccountsPaneSectionModel
  automaticSwitching: ReturnType<typeof useAutomaticAccountSwitching>
}) {
  const t = useTranslate()
  const title = t('accounts.automaticSwitch.title', 'Switch accounts automatically')
  if (!automaticSwitching || !matchesSettingsSearch(model.searchQuery, { title })) {
    return null
  }
  return (
    <SettingsGroup>
      <AutomaticAccountSwitchingSetting label={title} switching={automaticSwitching} />
    </SettingsGroup>
  )
}

// oxlint-disable-next-line max-lines-per-function -- the provider settings sections stay together in this component
export function ProviderSettings({
  provider,
  model
}: {
  provider: 'claude' | 'codex' | 'antigravity'
  model: AccountsPaneSectionModel
}) {
  const t = useTranslate()
  const {
    settings,
    updateSettings,
    accountRuntime,
    isRemoteAccountScope,
    recordFeatureInteraction,
    pausedAccounts
  } = model
  const claude = provider === 'claude'
  const claudeLocal = claude && !isRemoteAccountScope
  const agy =
    provider === 'antigravity' && !isRemoteAccountScope && accountRuntime.runtime === 'host'
  const [target, setTarget] = useState<'dialog' | 'terminals' | 'polling' | null>(null)
  const dialogContentRef = useRef<HTMLDivElement>(null)
  const pendingPollingFocusRef = useRef(false)
  const awaitingDefaultFocusRef = useRef(false)
  const defaultFocusedElementRef = useRef<Element | null>(null)
  const clearPendingPollingFocus = useCallback(() => {
    pendingPollingFocusRef.current = false
    awaitingDefaultFocusRef.current = false
    defaultFocusedElementRef.current = null
  }, [])
  const handleClaudeOAuthFocusStateChange = useCallback(
    (state: ClaudeOAuthUsageFocusState) => {
      if (state === 'loading' || !pendingPollingFocusRef.current) {
        return
      }
      const initialFocus = defaultFocusedElementRef.current
      clearPendingPollingFocus()
      if (state !== 'ready') {
        return
      }
      const dialog = dialogContentRef.current
      if (!dialog) {
        return
      }
      const active = document.activeElement
      const stillOnInitialFocus =
        initialFocus !== null
          ? active === initialFocus
          : active === dialog || active === document.body || active === null
      if (!stillOnInitialFocus) {
        return
      }
      const control = dialog.querySelector<HTMLElement>('#claude-oauth-usage')
      if (control && !control.matches(':disabled')) {
        control.focus()
      }
    },
    [clearPendingPollingFocus]
  )
  const terminals = useSettingsTargetReveal<HTMLSpanElement>(() => setTarget('terminals'))
  const polling = useSettingsTargetReveal<HTMLSpanElement>(() => setTarget('polling'))
  const rows =
    !target || !pausedAccounts
      ? []
      : (provider === 'codex'
          ? model.visibleCodexAccounts.map((account) => ({
              account,
              detail: getCodexAccountDisplayDetail(account, model.visibleCodexAccounts)
            }))
          : provider === 'claude'
            ? model.visibleClaudeAccounts.map((account) => ({
                account,
                detail: getClaudeAccountOrganizationLabel(account, t)
              }))
            : []
        ).filter(({ account }) => getProviderAccountRuntime(account).runtime === 'host')
  const includeTitle = t('accounts.directory.include', 'Include in automatic switching')
  const label = t('accounts.directory.settings', '{{provider}} settings', {
    provider: getAgentLabel(provider)
  })
  if (!claude && !agy && provider !== 'codex') {
    return null
  }
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          clearPendingPollingFocus()
        }
        setTarget(open ? 'dialog' : null)
      }}
    >
      {(claudeLocal || agy) && (
        <span hidden id={`accounts-${provider}-terminals`} ref={terminals} />
      )}
      {claude && <span hidden id="accounts-claude-polling" ref={polling} />}
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button size="icon-sm" variant="ghost-muted-inset" aria-label={label}>
              <SlidersHorizontal />
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DialogContent
        ref={dialogContentRef}
        scrollable
        className="sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          clearPendingPollingFocus()
          if (target !== 'polling' && target !== 'terminals') {
            return
          }
          const dialog = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
          const control = dialog?.querySelector<HTMLElement>(
            target === 'polling' ? '#claude-oauth-usage' : '[role="combobox"]'
          )
          if (control && !control.matches(':disabled')) {
            event.preventDefault()
            control.focus()
            return
          }
          // Remote host settings load asynchronously; keep Radix's dialog focus and defer until ready.
          if (target === 'polling') {
            pendingPollingFocusRef.current = true
            awaitingDefaultFocusRef.current = true
            defaultFocusedElementRef.current = null
            queueMicrotask(() => {
              if (awaitingDefaultFocusRef.current) {
                awaitingDefaultFocusRef.current = false
                const active = document.activeElement
                if (dialog && active && dialog.contains(active)) {
                  defaultFocusedElementRef.current = active
                }
              }
            })
          }
        }}
        onFocusCapture={(event) => {
          if (!pendingPollingFocusRef.current) {
            return
          }
          if (awaitingDefaultFocusRef.current) {
            awaitingDefaultFocusRef.current = false
            defaultFocusedElementRef.current = event.target
            return
          }
          if (event.target !== defaultFocusedElementRef.current) {
            clearPendingPollingFocus()
          }
        }}
        onPointerDownCapture={() => {
          if (pendingPollingFocusRef.current) {
            clearPendingPollingFocus()
          }
        }}
        onKeyDownCapture={() => {
          if (pendingPollingFocusRef.current) {
            clearPendingPollingFocus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{accountRuntime.label}</DialogDescription>
        </DialogHeader>
        <div className="divide-y border-y">
          {provider === 'codex' && (
            <p className="py-3 text-sm">
              {t(
                'accounts.directory.codexSessions',
                'Only new Codex sessions use the selected account.'
              )}
            </p>
          )}
          {claude && (
            <>
              {claudeLocal && (
                <RunningSessionSwitchSetting
                  copy={claudeAccountSwitchCopy(t)}
                  value={settings.claudeAccountSwitchRunningSessions}
                  onChange={(value) =>
                    updateSettings({ claudeAccountSwitchRunningSessions: value })
                  }
                />
              )}
              <ClaudeOAuthUsageSetting
                settings={settings}
                updateSettings={updateSettings}
                accountOwner={model.accountOwner}
                recordFeatureInteraction={recordFeatureInteraction}
                onFocusStateChange={handleClaudeOAuthFocusStateChange}
              />
            </>
          )}
          {agy && (
            <RunningSessionSwitchSetting
              copy={antigravityAccountSwitchCopy(t)}
              value={settings.antigravityAccountSwitchRunningSessions}
              onChange={(value) =>
                updateSettings({ antigravityAccountSwitchRunningSessions: value })
              }
            />
          )}
          {rows.length > 0 && pausedAccounts && provider !== 'antigravity' && (
            <div className="pt-3 pb-1.5">
              <h3 className="pb-1.5 text-sm font-medium">{includeTitle}</h3>
              <SettingsGroupScrollRows preserveRowState rowCount={rows.length} label={includeTitle}>
                {rows.map(({ account, detail }) => {
                  const primary = getManagedAccountPrimaryLabel(account)
                  const secondary = joinAccountDetails([
                    account.email !== primary ? account.email : null,
                    detail
                  ])
                  return (
                    <label
                      data-settings-row=""
                      className="flex items-center justify-between gap-3 py-1.5 text-sm"
                      key={account.id}
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        {primary}
                        {secondary && (
                          <span className="block text-settings-detail text-muted-foreground">
                            {secondary}
                          </span>
                        )}
                      </span>
                      <Switch
                        checked={!pausedAccounts.isPaused(provider, account.id)}
                        onCheckedChange={() => pausedAccounts.toggle(provider, account.id)}
                      />
                    </label>
                  )
                })}
              </SettingsGroupScrollRows>
            </div>
          )}
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button>{t('accounts.directory.done', 'Done')}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
