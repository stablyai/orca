import type {
  ClaudeResetGrantKind,
  ClaudeResetOffer
} from '../../../../../shared/agent-usage/rate-limits/claude-reset-grants'
import type { Translate } from '@/i18n/use-translate'

export const claudeResetKindTitle = (kind: ClaudeResetGrantKind, t: Translate): string =>
  kind === 'session'
    ? t('auto.components.status.bar.StatusBar.claudeResetKindSessionTitle', '5-hour reset')
    : kind === 'weekly'
      ? t('auto.components.status.bar.StatusBar.claudeResetKindWeeklyTitle', 'Weekly reset')
      : kind === 'fable'
        ? t('auto.components.status.bar.StatusBar.claudeResetKindFableTitle', 'Fable reset')
        : t('auto.components.status.bar.StatusBar.claudeResetKindFullTitle', 'Full reset')
const claudeResetKindInline = (kind: ClaudeResetGrantKind, count: number, t: Translate): string =>
  kind === 'session'
    ? t('auto.components.status.bar.StatusBar.claudeResetKindSession', '5-hour resets', {
        count,
        defaultValue_one: '5-hour reset'
      })
    : kind === 'weekly'
      ? t('auto.components.status.bar.StatusBar.claudeResetKindWeekly', 'weekly resets', {
          count,
          defaultValue_one: 'weekly reset'
        })
      : kind === 'fable'
        ? t('auto.components.status.bar.StatusBar.claudeResetKindFable', 'Fable resets', {
            count,
            defaultValue_one: 'Fable reset'
          })
        : t('auto.components.status.bar.StatusBar.claudeResetKindFull', 'full resets', {
            count,
            defaultValue_one: 'full reset'
          })
const claudeResetKindEffect = (kind: ClaudeResetGrantKind, t: Translate): string =>
  kind === 'session'
    ? t(
        'auto.components.status.bar.StatusBar.claudeResetEffectSession',
        'refills its 5-hour limit now'
      )
    : kind === 'weekly'
      ? t(
          'auto.components.status.bar.StatusBar.claudeResetEffectWeekly',
          'refills its weekly limit now'
        )
      : kind === 'fable'
        ? t(
            'auto.components.status.bar.StatusBar.claudeResetEffectFable',
            'returns what Fable used to its weekly limit'
          )
        : t(
            'auto.components.status.bar.StatusBar.claudeResetEffectFull',
            'refills its 5-hour and weekly limit now'
          )
export const formatClaudeResetTooltip = (
  offers: readonly ClaudeResetOffer[],
  totalCount: number,
  resetFailed: boolean,
  t: Translate
): string =>
  resetFailed
    ? t(
        'auto.components.status.bar.StatusBar.claudeRetryResetTooltip',
        "Reset didn't finish. Retry uses the same request"
      )
    : offers.length === 1
      ? t(
          'auto.components.status.bar.StatusBar.claudeUseSingleKindTooltip',
          'Uses 1 of {{count}} {{kind}}',
          {
            count: offers[0].resetsLeft,
            kind: claudeResetKindInline(offers[0].kind, offers[0].resetsLeft, t)
          }
        )
      : t(
          'auto.components.status.bar.StatusBar.claudeUseMultiKindTooltip',
          'Uses 1 of {{count}} limit resets',
          {
            count: totalCount,
            defaultValue_one: 'Uses 1 of {{count}} limit reset'
          }
        )
export const formatClaudeResetAvailableLabel = (count: number, t: Translate): string =>
  t(
    'auto.components.status.bar.StatusBar.claudeLimitResetsAvailable',
    '{{count}} limit resets available',
    {
      count,
      defaultValue_one: '{{count}} limit reset available'
    }
  )
export const formatClaudeResetOptionDetail = (
  offer: ClaudeResetOffer,
  locale: string,
  t: Translate
): string =>
  offer.endsAt === null
    ? t('auto.components.status.bar.StatusBar.claudeResetOptionLeft', '{{count}} left', {
        count: offer.resetsLeft
      })
    : t(
        'auto.components.status.bar.StatusBar.claudeResetOptionLeftUntil',
        '{{count}} left · use by {{date}}',
        {
          count: offer.resetsLeft,
          date: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(
            new Date(offer.endsAt)
          )
        }
      )

export function formatClaudeResetConfirmDescription(
  offer: ClaudeResetOffer,
  singleKind: boolean,
  t: Translate,
  accountLabel?: string,
  hostLabel?: string
): string {
  const effect = claudeResetKindEffect(offer.kind, t)
  const useCount = singleKind && offer.resetsLeft > 1
  const kind = claudeResetKindInline(offer.kind, useCount ? offer.resetsLeft : 1, t)
  const vars = { count: offer.resetsLeft, kind, account: accountLabel, host: hostLabel, effect }
  return accountLabel && hostLabel
    ? useCount
      ? t(
          'auto.components.status.bar.StatusBar.claudeConfirmHostResetCount',
          'This uses one of {{count}} {{kind}} for {{account}} on {{host}} and {{effect}}.',
          vars
        )
      : t(
          'auto.components.status.bar.StatusBar.claudeConfirmHostReset',
          'This uses one {{kind}} for {{account}} on {{host}} and {{effect}}.',
          vars
        )
    : accountLabel
      ? useCount
        ? t(
            'auto.components.status.bar.StatusBar.claudeConfirmAccountResetCount',
            'This uses one of {{count}} {{kind}} for {{account}} and {{effect}}.',
            vars
          )
        : t(
            'auto.components.status.bar.StatusBar.claudeConfirmAccountReset',
            'This uses one {{kind}} for {{account}} and {{effect}}.',
            vars
          )
      : useCount
        ? t(
            'auto.components.status.bar.StatusBar.claudeConfirmActiveResetCount',
            'This uses one of {{count}} {{kind}} for the active account and {{effect}}.',
            vars
          )
        : t(
            'auto.components.status.bar.StatusBar.claudeConfirmActiveReset',
            'This uses one {{kind}} for the active account and {{effect}}.',
            vars
          )
}
