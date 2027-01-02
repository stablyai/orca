// A received link's review, laid out as the Share dialog's pages: the same part names and flag spots,
// with every file read from the review instead of a candidate.
import { getIntlLocale, translate } from '@/i18n/i18n'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import type { BotShareReview } from '#shared/bots/sharing/bot-share-received'
import { BOT_CONNECTORS } from '../connectors/bot-connectors'

/** "GitHub, Slack": the accounts a bot made from the link asks its owner to connect. */
export function reviewAccounts(review: BotShareReview): string[] {
  return review.bot.connectors.map(
    ({ kind }) =>
      BOT_CONNECTORS.find((connector) => connector.id === kind)?.label ??
      (kind === 'composio' ? 'Composio' : kind)
  )
}

/** "Dara · Nov 8, 2026 · Not reviewed": who shared it and when, from their account. */
export function reviewByline(review: BotShareReview): string {
  const date = uiDateTimeFormat(
    { month: 'short', day: 'numeric', year: 'numeric' },
    getIntlLocale()
  ).format(new Date(review.publishedAt))
  return translate('bots.share.review.byline', '{{who}} · {{date}} · Not reviewed', {
    who: review.publisher ?? translate('bots.share.review.someone', 'Someone'),
    date
  })
}
