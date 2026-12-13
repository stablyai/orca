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
  const agy =
    provider === 'antigravity' && !isRemoteAccountScope && accountRuntime.runtime === 'host'
  const rows = (
    provider === 'codex'
      ? model.visibleCodexAccounts
      : provider === 'claude'
        ? model.visibleClaudeAccounts
        : []
  ).filter((account) => getProviderAccountRuntime(account).runtime === 'host')
  const label = t('accounts.directory.settings', '{{provider}} settings', {
    provider: getAgentLabel(provider)
  })
  const auto = pausedAccounts && rows.length > 0
  if (!claude && !agy && !auto && provider !== 'codex') {
    return null
  }
  return (
    <Dialog>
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
      <DialogContent scrollable className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{accountRuntime.label}</DialogDescription>
        </DialogHeader>
        <div className="divide-y border-y">
          {provider === 'codex' && (
            <p className="py-3 text-sm">
              {t(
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
          {auto && pausedAccounts && provider !== 'antigravity' && (
            <div className="space-y-3 py-3">
              <h3 className="text-sm font-medium">
                {t('accounts.directory.include', 'Include in automatic switching')}
              </h3>
              {rows.map((account) => (
                <label className="flex items-center justify-between gap-3 text-sm" key={account.id}>
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {getManagedAccountPrimaryLabel(account)}
                    {account.email && account.email !== getManagedAccountPrimaryLabel(account) && (
                      <span className="block text-settings-detail text-muted-foreground">
                        {account.email}
                      </span>
                    )}
                  </span>
                  <Switch
                    checked={!pausedAccounts.isPaused(provider, account.id)}
                    onCheckedChange={() => pausedAccounts.toggle(provider, account.id)}
                  />
                </label>
              ))}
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
