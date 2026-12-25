import type { Translate } from '../../../i18n/mobile-i18n'

export function mobileBotBudgetNoticeSentences(t: Translate) {
  return {
    botBudgetExhausted: () =>
      t('session.writeNotice.botBudgetExhausted', 'This bot has reached its daily budget.'),
    botBudgetAccountingUnavailable: () =>
      t(
        'session.writeNotice.botBudgetAccountingUnavailable',
        'Usage data is not sufficient to verify this bot’s budget.'
      )
  }
}
