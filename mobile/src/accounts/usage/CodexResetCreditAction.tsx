import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { ResetCreditAction } from '../../components/reset-credit-action'
import type { CodexResetCreditSummary } from './codex-reset-credit'

export function CodexResetCreditAction(props: {
  summary: CodexResetCreditSummary
  scopeLabel?: string | null
  busy: boolean
  disabled: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  return (
    <ResetCreditAction
      {...props}
      subtitleFallback={t(
        'components.codexResetCreditAction.earnedReset',
        'Earned Codex rate-limit reset'
      )}
      useA11yLabel={t(
        'components.codexResetCreditAction.useResetLabel',
        'Use Codex rate-limit reset'
      )}
      busyA11yLabel={t(
        'components.codexResetCreditAction.resettingLabel',
        'Resetting Codex rate limits'
      )}
      hintFallback={t(
        'components.codexResetCreditAction.activeAccountHint',
        'Uses one earned reset for the active Codex account'
      )}
    />
  )
}
