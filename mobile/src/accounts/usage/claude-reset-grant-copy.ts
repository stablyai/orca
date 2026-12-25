import type {
  ClaudeRateLimitResetOutcome,
  ClaudeResetGrantKind,
  ClaudeResetOffer
} from '../../../../src/shared/agent-usage/rate-limits/claude-reset-grants'
import { translate, type Translate } from '../../i18n/mobile-i18n'

export function claudeResetKindTitle(kind: ClaudeResetGrantKind, t: Translate): string {
  switch (kind) {
    case 'session':
      return t('components.claudeResetGrant.kindSessionTitle', '5-hour reset')
    case 'weekly':
      return t('components.claudeResetGrant.kindWeeklyTitle', 'Weekly reset')
    case 'fable':
      return t('components.claudeResetGrant.kindFableTitle', 'Fable reset')
    case 'full':
      return t('components.claudeResetGrant.kindFullTitle', 'Full reset')
  }
}

function claudeResetKindInline(kind: ClaudeResetGrantKind, count: number, t: Translate): string {
  switch (kind) {
    case 'session':
      return count === 1
        ? t('components.claudeResetGrant.kindSession_one', '5-hour reset')
        : t('components.claudeResetGrant.kindSession_other', '5-hour resets')
    case 'weekly':
      return count === 1
        ? t('components.claudeResetGrant.kindWeekly_one', 'weekly reset')
        : t('components.claudeResetGrant.kindWeekly_other', 'weekly resets')
    case 'fable':
      return count === 1
        ? t('components.claudeResetGrant.kindFable_one', 'Fable reset')
        : t('components.claudeResetGrant.kindFable_other', 'Fable resets')
    case 'full':
      return count === 1
        ? t('components.claudeResetGrant.kindFull_one', 'full reset')
        : t('components.claudeResetGrant.kindFull_other', 'full resets')
  }
}

function claudeResetKindEffect(kind: ClaudeResetGrantKind, t: Translate): string {
  switch (kind) {
    case 'session':
      return t('components.claudeResetGrant.effectSession', 'refills its 5-hour limit now')
    case 'weekly':
      return t('components.claudeResetGrant.effectWeekly', 'refills its weekly limit now')
    case 'fable':
      return t(
        'components.claudeResetGrant.effectFable',
        'returns what Fable used to its weekly limit'
      )
    case 'full':
      return t('components.claudeResetGrant.effectFull', 'refills its 5-hour and weekly limit now')
  }
}

export function formatClaudeResetOptionDetail(
  offer: ClaudeResetOffer,
  locale: string,
  t: Translate
): string {
  if (offer.endsAt === null) {
    return t('components.claudeResetGrant.optionLeft', '{{count}} left', {
      count: offer.resetsLeft
    })
  }
  const date = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(
    new Date(offer.endsAt)
  )
  return t('components.claudeResetGrant.optionLeftUntil', '{{count}} left · use by {{date}}', {
    count: offer.resetsLeft,
    date
  })
}

export function formatClaudeResetConfirmMessage(
  offer: ClaudeResetOffer,
  singleKind: boolean,
  accountLabel: string | null,
  t: Translate
): string {
  const effect = claudeResetKindEffect(offer.kind, t)
  const useCount = singleKind && offer.resetsLeft > 1
  const kind = claudeResetKindInline(offer.kind, useCount ? offer.resetsLeft : 1, t)
  const vars = { count: offer.resetsLeft, kind, account: accountLabel ?? undefined, effect }
  if (accountLabel) {
    return useCount
      ? t(
          'components.claudeResetGrant.confirmAccountResetCount',
          'This uses one of {{count}} {{kind}} for {{account}} and {{effect}}.',
          vars
        )
      : t(
          'components.claudeResetGrant.confirmAccountReset',
          'This uses one {{kind}} for {{account}} and {{effect}}.',
          vars
        )
  }
  return useCount
    ? t(
        'components.claudeResetGrant.confirmActiveResetCount',
        'This uses one of {{count}} {{kind}} for the active account and {{effect}}.',
        vars
      )
    : t(
        'components.claudeResetGrant.confirmActiveReset',
        'This uses one {{kind}} for the active account and {{effect}}.',
        vars
      )
}

export function getClaudeResetGrantOutcomeCopy(outcome: ClaudeRateLimitResetOutcome): {
  title: string
  message: string
} {
  switch (outcome) {
    case 'reset':
    case 'alreadyUsed':
      return {
        title:
          outcome === 'reset'
            ? translate('components.claudeResetGrant.resetTitle', 'Rate limits reset')
            : translate('components.claudeResetGrant.alreadyAppliedTitle', 'Reset already applied'),
        message: translate(
          'components.claudeResetGrant.refresh',
          'Claude usage has been refreshed.'
        )
      }
    case 'notLimited':
      return {
        title: translate('components.claudeResetGrant.nothingToResetTitle', 'Nothing to reset'),
        message: translate(
          'components.claudeResetGrant.nothingToResetMessage',
          'No eligible Claude rate-limit window is exhausted.'
        )
      }
    case 'cooldown':
      return {
        title: translate('components.claudeResetGrant.cooldownTitle', 'Reset on cooldown'),
        message: translate(
          'components.claudeResetGrant.cooldownMessage',
          'Wait a moment before using another Claude reset.'
        )
      }
    case 'expired':
      return {
        title: translate('components.claudeResetGrant.expiredTitle', 'Reset expired'),
        message: translate(
          'components.claudeResetGrant.expiredMessage',
          'This Claude reset grant has expired.'
        )
      }
    case 'ineligible':
    case 'notNext':
    case 'staleOffer':
      return {
        title: translate(
          'components.claudeResetGrant.detailsChangedTitle',
          'Reset details changed'
        ),
        message: translate(
          'components.claudeResetGrant.detailsChangedMessage',
          'The account or reset offer changed before the host contacted Claude. Review the updated details, then try again.'
        )
      }
    case 'authError':
      return {
        title: translate('components.claudeResetGrant.authErrorTitle', 'Sign in required'),
        message: translate(
          'components.claudeResetGrant.authErrorMessage',
          'Sign in to this Claude account before using a reset.'
        )
      }
    case 'rateLimited':
      return {
        title: translate('components.claudeResetGrant.rateLimitedTitle', 'Too many requests'),
        message: translate(
          'components.claudeResetGrant.rateLimitedMessage',
          "Claude rate-limited the reset request. Try again in a moment — retrying won't use a second reset."
        )
      }
    case 'unavailable':
      return {
        title: translate('components.claudeResetGrant.unavailableTitle', 'Reset unavailable'),
        message: translate(
          'components.claudeResetGrant.unavailableMessage',
          "This host couldn't reach Claude to apply the reset."
        )
      }
    case 'unconfirmed':
    case 'failed':
      return {
        title: translate('components.claudeResetGrant.failedTitle', "Reset didn't finish"),
        message: translate(
          'components.claudeResetGrant.failedMessage',
          "Couldn't confirm the reset. Retry won't use a second reset."
        )
      }
  }
}
