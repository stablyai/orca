import {
  ANTIGRAVITY_AUTO_SWITCH_STRATEGIES,
  DEFAULT_ANTIGRAVITY_AUTO_SWITCH_STRATEGY,
  type AntigravityAutoSwitchStrategy
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-switch-settings'
import { useTranslate } from '@/i18n/use-translate'
import { getRunningSessionSwitchSearchEntries } from './running-session-switch-search'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SearchableSetting } from '../section-layout/SearchableSetting'

function isStrategy(value: string): value is AntigravityAutoSwitchStrategy {
  return ANTIGRAVITY_AUTO_SWITCH_STRATEGIES.some((strategy) => strategy === value)
}

/** Which Antigravity quota pool(s) may trigger an automatic switch of the shared host login. */
export function AntigravityAutoSwitchStrategySetting({
  value,
  onChange
}: {
  /** Absent means 'either'. */
  value: AntigravityAutoSwitchStrategy | undefined
  onChange: (value: AntigravityAutoSwitchStrategy) => void
}): React.JSX.Element {
  const t = useTranslate()
  const active = value ?? DEFAULT_ANTIGRAVITY_AUTO_SWITCH_STRATEGY
  const title = t('accounts.antigravity.autoSwitchStrategy.title', 'Auto-switch quota strategy')
  const description =
    active === 'gemini'
      ? t(
          'accounts.antigravity.autoSwitchStrategy.geminiDescription',
          'Only Gemini quota limits switch accounts; Claude/GPT (3p) limits stay on the current account.'
        )
      : active === '3p'
        ? t(
            'accounts.antigravity.autoSwitchStrategy.thirdPartyDescription',
            'Only Claude/GPT (Opus / 3p) quota limits switch accounts; Gemini limits stay on the current account.'
          )
        : t(
            'accounts.antigravity.autoSwitchStrategy.eitherDescription',
            'Switch accounts when either Gemini or Claude/GPT (3p) quota limits are reached.'
          )
  return (
    <SearchableSetting
      forceVisible
      title={title}
      description={description}
      keywords={getRunningSessionSwitchSearchEntries().antigravity.keywords}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3"
    >
      <div className="min-w-0 flex-1 basis-64 space-y-0.5">
        <Label>{title}</Label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <Select
        value={active}
        onValueChange={(next) => {
          if (isStrategy(next)) {
            onChange(next)
          }
        }}
      >
        <SelectTrigger size="sm" className="min-w-52 max-w-full" aria-label={title}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="either">
            {t('accounts.antigravity.autoSwitchStrategy.either', 'Either pool (default)')}
          </SelectItem>
          <SelectItem value="gemini">
            {t('accounts.antigravity.autoSwitchStrategy.gemini', 'Gemini only')}
          </SelectItem>
          <SelectItem value="3p">
            {t('accounts.antigravity.autoSwitchStrategy.thirdParty', 'Claude/GPT (Opus / 3p) only')}
          </SelectItem>
        </SelectContent>
      </Select>
    </SearchableSetting>
  )
}
