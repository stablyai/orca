import { getRunningSessionSwitchSearchEntries } from './running-session-switch-search'
import type { ClaudeAccountSwitchSetting } from '../../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import { useTranslate } from '@/i18n/use-translate'
import type { AccountSwitchCopy } from '@/lib/provider-accounts/account-switch-copy'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'

const POLICIES: readonly ClaudeAccountSwitchSetting[] = ['ask', 'choose', 'restart', 'keep']

function isPolicy(value: string): value is ClaudeAccountSwitchSetting {
  return POLICIES.some((policy) => policy === value)
}

/** What an account switch does with the agent still running in terminals on the old account. */
export function RunningSessionSwitchSetting({
  copy,
  value,
  onChange
}: {
  copy: AccountSwitchCopy
  /** Absent means 'ask'. */
  value: ClaudeAccountSwitchSetting | undefined
  onChange: (value: ClaudeAccountSwitchSetting) => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = copy.settingTitle
  const description =
    value === 'keep'
      ? t('accounts.directory.keep', 'Running sessions stay on the previous account.')
      : value === 'choose'
        ? t(
            'accounts.directory.choose',
            'After a switch, Orca asks which running sessions to restart on the new account.'
          )
        : value === 'restart'
          ? copy.agent === 'antigravity'
            ? t(
                'accounts.directory.restartAgy',
                'Busy sessions stop their work and restart. Sessions without a saved chat start a new one.'
              )
            : t(
                'accounts.directory.restart',
                'Eligible sessions restart on the new account, interrupting any work in progress.'
              )
          : copy.settingDescription
  return (
    <SearchableSetting
      forceVisible
      title={title}
      description={description}
      keywords={getRunningSessionSwitchSearchEntries()[copy.agent].keywords}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 flex-1 basis-64 space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Select
        value={value ?? 'ask'}
        onValueChange={(next) => {
          if (isPolicy(next)) {
            onChange(next)
          }
        }}
      >
        <SelectTrigger size="sm" className="min-w-52 max-w-full" aria-label={title}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ask">
            {t('accounts.claude.switchSessions.settingAsk', 'Restart idle sessions')}
          </SelectItem>
          <SelectItem value="choose">
            {t('accounts.claude.switchSessions.settingChoose', 'Ask')}
          </SelectItem>
          <SelectItem value="restart">
            {t('accounts.claude.switchSessions.settingRestart', 'Always restart')}
          </SelectItem>
          <SelectItem value="keep">
            {t('accounts.claude.switchSessions.settingKeep', 'Never restart')}
          </SelectItem>
        </SelectContent>
      </Select>
    </SearchableSetting>
  )
}
