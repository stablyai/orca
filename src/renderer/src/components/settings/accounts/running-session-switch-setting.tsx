import { getRunningSessionSwitchSearchEntries } from './running-session-switch-search'
import type { ClaudeAccountSwitchRunningSessions } from '../../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import { useTranslate } from '@/i18n/use-translate'
import type { AccountSwitchCopy } from '@/lib/provider-accounts/account-switch-copy'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'

const POLICIES: readonly ClaudeAccountSwitchRunningSessions[] = ['ask', 'restart', 'keep']

function isPolicy(value: string): value is ClaudeAccountSwitchRunningSessions {
  return POLICIES.some((policy) => policy === value)
}

/** What an account switch does with the agent still running in terminals on the old account. */
export function RunningSessionSwitchSetting({
  copy,
  value,
  onChange,
  description,
  askDescription,
  disabled
}: {
  copy: AccountSwitchCopy
  /** Absent means 'ask'. */
  value: ClaudeAccountSwitchRunningSessions | undefined
  onChange: (value: ClaudeAccountSwitchRunningSessions) => void
  /** Replaces the copy's own description, for a host that cannot answer this row yet. */
  description?: string
  /** Replaces the `ask` item's label, for a scope where Ask leaves idle sessions behind. */
  askDescription?: string
  /** The row is read-only: the host does not answer this setting. */
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const title = copy.settingTitle
  // A host that cannot answer this row yet shows the plain copy instead of the policy text.
  const rowDescription = description ?? switchDescription(copy, value, t)
  return (
    <SearchableSetting
      forceVisible
      title={title}
      description={rowDescription}
      keywords={getRunningSessionSwitchSearchEntries()[copy.agent].keywords}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 flex-1 basis-64 space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">{rowDescription}</p>
      </div>
      <Select
        value={value ?? 'ask'}
        disabled={disabled}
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
            {askDescription ??
              t('accounts.claude.switchSessions.settingAsk', 'Restart idle sessions')}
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

function switchDescription(
  copy: AccountSwitchCopy,
  value: ClaudeAccountSwitchRunningSessions | undefined,
  t: ReturnType<typeof useTranslate>
): string {
  return value === 'keep'
    ? t('accounts.directory.keep', 'Running sessions stay on the previous account.')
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
}
