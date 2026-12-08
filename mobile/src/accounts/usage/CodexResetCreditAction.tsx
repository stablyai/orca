import { RotateCcw } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Button } from '../../ui/components/Button'
import { ListRow } from '../../ui/components/ListRow'
import type { CodexResetCreditSummary } from './codex-reset-credit'

export function CodexResetCreditAction({
  summary,
  scopeLabel,
  busy,
  disabled,
  onPress
}: {
  summary: CodexResetCreditSummary
  scopeLabel?: string | null
  busy: boolean
  disabled: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  return (
    <ListRow
      title={summary.availabilityLabel}
      subtitle={
        [summary.expiryLabel, scopeLabel].filter(Boolean).join(' · ') ||
        t('components.codexResetCreditAction.earnedReset', 'Earned Codex rate-limit reset')
      }
      trailing={
        <Button
          label={t('components.codexResetCreditAction.useReset', 'Use reset')}
          loadingLabel={t('components.codexResetCreditAction.resetting', 'Resetting…')}
          loading={busy}
          icon={RotateCcw}
          variant="secondary"
          size="sm"
          onPress={onPress}
          disabled={disabled}
          accessibilityLabel={
            busy
              ? t('components.codexResetCreditAction.resettingLabel', 'Resetting Codex rate limits')
              : t('components.codexResetCreditAction.useResetLabel', 'Use Codex rate-limit reset')
          }
          accessibilityHint={
            scopeLabel
              ? t(
                  'components.codexResetCreditAction.scopedHint',
                  'Uses one earned reset for {{scopeLabel}}',
                  { scopeLabel }
                )
              : t(
                  'components.codexResetCreditAction.activeAccountHint',
                  'Uses one earned reset for the active Codex account'
                )
          }
        />
      }
    />
  )
}
