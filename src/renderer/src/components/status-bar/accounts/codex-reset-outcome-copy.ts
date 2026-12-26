import type { CodexRateLimitResetOutcome } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { translate } from '@/i18n/i18n'

export function formatCodexResetOutcomeNotice(outcome: CodexRateLimitResetOutcome): string {
  switch (outcome) {
    case 'reset':
      return translate('components.native-chat.usage.outcome.reset', 'Codex limits were reset.')
    case 'nothingToReset':
      return translate(
        'components.native-chat.usage.outcome.nothingToReset',
        'Nothing to reset right now.'
      )
    case 'noCredit':
      return translate(
        'components.native-chat.usage.outcome.noCredit',
        'No Codex reset credit is left on this account.'
      )
    case 'alreadyRedeemed':
      return translate(
        'components.native-chat.usage.outcome.alreadyRedeemed',
        'That reset credit was already used.'
      )
  }
}

export function formatCodexResetFailureMessage(): string {
  return translate(
    'components.native-chat.usage.resetFailed',
    'Codex limits couldn’t be reset. Try again.'
  )
}
