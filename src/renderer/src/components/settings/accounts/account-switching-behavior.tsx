import { useState } from 'react'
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
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { ClaudeOAuthUsageSetting } from './claude/claude-oauth-usage-setting'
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
  const claude = provider === 'claude' && !isRemoteAccountScope
  const localHost = !isRemoteAccountScope && accountRuntime.runtime === 'host'
  const agy =
    provider === 'antigravity' && !isRemoteAccountScope && accountRuntime.runtime === 'host'
  const [target, setTarget] = useState<'dialog' | 'terminals' | 'polling' | null>(null)
  const terminals = useSettingsTargetReveal<HTMLSpanElement>(() => setTarget('terminals'))
  const polling = useSettingsTargetReveal<HTMLSpanElement>(() => setTarget('polling'))
  const rows = !target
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
  const label = t('accounts.directory.settings', '{{provider}} settings', {
    provider: getAgentLabel(provider)
  })
  const remoteClaudeInclusion =
    provider === 'claude' &&
    pausedAccounts &&
    model.visibleClaudeAccounts.some(
      (account) => getProviderAccountRuntime(account).runtime === 'host'
    )
  if (!claude && !agy && !remoteClaudeInclusion && provider !== 'codex') {
    return null
  }
  return (
    <Dialog open={target !== null} onOpenChange={(open) => setTarget(open ? 'dialog' : null)}>
      {(claude || agy) && <span hidden id={`accounts-${provider}-terminals`} ref={terminals} />}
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
        scrollable
        className="sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          if (target !== 'polling' && target !== 'terminals') {
            return
          }
          const control =
            event.currentTarget instanceof HTMLElement &&
            event.currentTarget.querySelector<HTMLElement>(
              target === 'polling' ? '#claude-oauth-usage' : '[role="combobox"]'
            )
          if (control) {
            event.preventDefault()
            control.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{accountRuntime.label}</DialogDescription>
        </DialogHeader>
        <div className="divide-y border-y">
          {provider !== 'antigravity' && localHost && (
            <RoundRobinSettings provider={provider} model={model} rows={rows} />
          )}
          {provider === 'codex' && (
            <p className="py-3 text-sm">
              {localHost && settings.roundRobinAccounts?.codex?.enabled === true
                ? t(
                    'accounts.directory.codexTerminals',
                    'New Codex terminals use the selected account. Running terminals keep their original login.'
                  )
                : t(
                    'accounts.directory.codexSessions',
                    'New Codex sessions use the selected account. Running sessions keep their original login.'
                  )}
            </p>
          )}
          {claude && (
            <>
              <RunningSessionSwitchSetting
                copy={claudeAccountSwitchCopy(t)}
                value={settings.claudeAccountSwitchRunningSessions}
                onChange={(value) => updateSettings({ claudeAccountSwitchRunningSessions: value })}
              />
              <ClaudeOAuthUsageSetting
                settings={settings}
                updateSettings={updateSettings}
                recordFeatureInteraction={recordFeatureInteraction}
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
            <div className="space-y-3 py-3">
              <h3 className="text-sm font-medium">
                {t('accounts.directory.include', 'Include in automatic switching')}
              </h3>
              {rows.map(({ account, detail }) => {
                const primary = getManagedAccountPrimaryLabel(account)
                const secondary = joinAccountDetails([
                  account.email !== primary ? account.email : null,
                  detail
                ])
                return (
                  <label
                    className="flex items-center justify-between gap-3 text-sm"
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

function RoundRobinSettings({
  provider,
  model,
  rows
}: {
  provider: 'codex' | 'claude'
  model: AccountsPaneSectionModel
  rows: {
    account: (
      | AccountsPaneSectionModel['visibleClaudeAccounts']
      | AccountsPaneSectionModel['visibleCodexAccounts']
    )[number]
    detail: string | null | undefined
  }[]
}) {
  const t = useTranslate()
  const policies = model.settings.roundRobinAccounts
  const policy = policies?.[provider]
  const ids = Array.isArray(policy?.ids) ? policy.ids : []
  const enabled = policy?.enabled === true
  const save = (next: boolean, participants: string[]) =>
    model.updateSettings({
      roundRobinAccounts: { ...policies, [provider]: { enabled: next, ids: participants } }
    })
  return (
    <div className="space-y-3 py-3">
      <label className="flex items-center justify-between gap-3 text-sm font-medium">
        {t('accounts.roundRobin.title', 'Round Robin for new chats')}
        <Switch checked={enabled} onCheckedChange={(value) => save(value, ids)} />
      </label>
      <p className="text-settings-detail text-muted-foreground">
        {t(
          'accounts.roundRobin.description',
          'New local chats take turns using the accounts you include below, in saved order. Each chat keeps its account. Paused, signed-out and limited accounts are skipped.'
        )}
      </p>
      {enabled && (
        <>
          {rows.map(({ account, detail }) => {
            const primary = getManagedAccountPrimaryLabel(account)
            const secondary = joinAccountDetails([
              account.email !== primary ? account.email : null,
              detail
            ])
            return (
              <label key={account.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {primary}
                  {secondary && (
                    <span className="block text-settings-detail text-muted-foreground">
                      {secondary}
                    </span>
                  )}
                </span>
                <Switch
                  checked={ids.includes(account.id)}
                  onCheckedChange={(value) =>
                    save(true, value ? [...ids, account.id] : ids.filter((id) => id !== account.id))
                  }
                />
              </label>
            )
          })}
          <p className="text-settings-detail text-muted-foreground">
            {t(
              'accounts.roundRobin.empty',
              'If no included account is available, new chats cannot start. Turn off Round Robin to use the selected account.'
            )}
          </p>
        </>
      )}
    </div>
  )
}
