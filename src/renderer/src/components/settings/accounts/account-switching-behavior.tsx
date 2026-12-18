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
import { SettingsGroup, SettingsGroupScrollRows } from '../section-layout/SettingsGroup'
import { ClaudeOAuthUsageSetting } from './claude/claude-oauth-usage-setting'
import { RunningSessionSwitchSetting } from './running-session-switch-setting'
import {
  claudeAccountSwitchCopy,
  antigravityAccountSwitchCopy
} from '@/lib/provider-accounts/account-switch-copy'
import { Button } from '../../ui/button'
import { Switch } from '../../ui/switch'
import { NumberField } from '../form-controls/SettingsFormControls'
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
      {automaticSwitching.enabled && !model.isRemoteAccountScope ? (
        <NumberField
          label={t('accounts.claude.switchThreshold.title', 'Switch Claude accounts early')}
          description={t(
            'accounts.claude.switchThreshold.description',
            'Percent of the 5-hour or weekly limit at which to switch. Leave empty to wait for the limit.'
          )}
          value={model.settings.claudeAccountSwitchThreshold}
          min={50}
          max={99}
          integer
          suffix="%"
          onChange={(value) => model.updateSettings({ claudeAccountSwitchThreshold: value })}
          onClear={() => model.updateSettings({ claudeAccountSwitchThreshold: undefined })}
        />
      ) : null}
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
  const [target, setTarget] = useState<'dialog' | 'terminals' | 'polling' | null>(null)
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
