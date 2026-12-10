import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '../../store'
import { ProviderPanel } from '../status-bar/usage/provider-usage-panel'
import { getUsageRosterRowState } from '../status-bar/usage/usage-roster-row-state'

export function CodeBuddyUsagePane(): React.JSX.Element {
  const t = useTranslate()
  const reading = useAppStore((s) => s.rateLimits.codebuddy)
  const state = reading ? getUsageRosterRowState(reading, Boolean(reading.creditBalance), t) : null
  return (
    <div className="space-y-3 rounded-lg border border-border/60 bg-card/30 p-4">
      <h3 className="text-sm font-semibold">{t('usage.codeBuddyCn.name', 'CodeBuddy CN')}</h3>
      <p className="text-sm text-muted-foreground">
        {t(
          'usage.codeBuddyCn.snapshotOnly',
          'Current balance from the saved Windows billing session, not usage history. Orca does not verify which account is signed in on the website.'
        )}
      </p>
      {reading?.creditBalance ? (
        <ProviderPanel p={reading} embedded />
      ) : state ? (
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>{state.statusLabel}</p>
          {state.detail ? <p>{state.detail}</p> : null}
        </div>
      ) : null}
    </div>
  )
}
