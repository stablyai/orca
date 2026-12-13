import type { ClaudeAccountSwitchRunningSessions } from '../../../../../shared/agent-accounts/claude/claude-account-switch-settings'
import { useTranslate } from '@/i18n/use-translate'
import type { AccountSwitchCopy } from '@/lib/provider-accounts/account-switch-copy'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { searchKeywords } from '../search/settings-search-keywords'

const POLICIES: readonly ClaudeAccountSwitchRunningSessions[] = ['ask', 'restart', 'keep']

function isPolicy(value: string): value is ClaudeAccountSwitchRunningSessions {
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
  value: ClaudeAccountSwitchRunningSessions | undefined
  onChange: (value: ClaudeAccountSwitchRunningSessions) => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = copy.settingTitle
  const description = copy.settingDescription
  const agentKeywords =
    copy.agent === 'antigravity'
      ? searchKeywords(
          [
            { key: 'accounts.antigravity.keyword.antigravity', fallback: 'antigravity' },
            { key: 'accounts.antigravity.keyword.agy', fallback: 'agy' }
          ],
          t
        )
      : searchKeywords(
          [{ key: 'auto.components.settings.accounts.search.e14049e1a8', fallback: 'claude' }],
          t
        )
  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={[
        ...agentKeywords,
        ...searchKeywords(
          [
            { key: 'auto.components.settings.accounts.search.06662af91e', fallback: 'account' },
            { key: 'auto.components.settings.accounts.search.5b3f18ef4a', fallback: 'switch' },
            { key: 'accounts.claude.switchSessions.keyword.restart', fallback: 'restart' },
            { key: 'accounts.claude.switchSessions.keyword.running', fallback: 'running' },
            { key: 'auto.components.settings.accounts.search.9c4e40cf6b', fallback: 'session' }
          ],
          t
        )
      ]}
      className="flex items-center justify-between gap-4 py-3"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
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
        <SelectTrigger size="sm" className="w-[176px]" aria-label={title}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="ask">
            {t('accounts.claude.switchSessions.settingAsk', 'Restart idle sessions')}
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
