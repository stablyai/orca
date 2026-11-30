import type { Translate } from '@/i18n/use-translate'
import type { NativeChatUsageLimitAutoContinueState } from './native-chat-usage-limit-auto-continue-setting'

/** unknown: no time to wait for. waiting: before Continue applies. ready: Continue applies now. */
export type UsageLimitPhase = 'unknown' | 'waiting' | 'ready'

export type UsageLimitRowWordsInput = {
  phase: UsageLimitPhase
  /** The provider's own reset has passed. Continue can apply sooner (an account switch), when
   *  the account may still be spent, so only this claims the agent has usage again. */
  usageAgain: boolean
  /** The agent's display name, or the translated generic agent. */
  agent: string
  /** The agent's limit sentence without a reset clause, e.g. "Codex hit its session limit." */
  sentence: string
  auto: NativeChatUsageLimitAutoContinueState | null
  /** When Continue applies, in the reader's clock. */
  manualTime: string | null
  /** When Orca continues by itself, when scheduled. */
  autoTime: string | null
  /** The schedule is exactly when Continue applies. */
  sameTime: boolean
  /** The account the chat moved to, itself out of quota until `manualTime`. */
  limitedAccount?: string
}

export type UsageLimitRowWords = {
  title: string
  /** The wait's time only; none once Continue applies. */
  subline: string | null
  /** What the dock's live region says in place of the title and subline. */
  summary: string
}

function accessibleStatus(input: UsageLimitRowWordsInput, t: Translate): string {
  const { phase, agent, auto, manualTime, autoTime, sameTime } = input
  if (phase === 'unknown') {
    return autoTime
      ? t(
          'components.native-chat.usageLimitActions.statusUnknownAuto',
          'Reset time unknown. Orca will continue this chat at {{time}}.',
          { time: autoTime }
        )
      : t('components.native-chat.usageLimitActions.statusUnknown', 'Reset time unknown.')
  }
  // In ready, never assert an inaccurate clock time; still announce when auto-continue is scheduled.
  if (phase === 'ready' && input.usageAgain) {
    return auto?.kind === 'scheduled'
      ? t(
          'components.native-chat.usageLimitActions.statusHasUsageAutoScheduled',
          '{{agent}} has usage again. Automatic continuation is scheduled; open More actions to cancel it.',
          { agent }
        )
      : t('components.native-chat.usageLimitActions.statusHasUsage', '{{agent}} has usage again.', {
          agent
        })
  }
  if (phase === 'ready') {
    return auto?.kind === 'scheduled'
      ? t(
          'components.native-chat.usageLimitActions.statusCanContinueNowAutoScheduled',
          '{{agent}} can continue now. Automatic continuation is scheduled; open More actions to cancel it.',
          { agent }
        )
      : t(
          'components.native-chat.usageLimitActions.statusCanContinueNow',
          '{{agent}} can continue now.',
          { agent }
        )
  }
  if (input.limitedAccount !== undefined && manualTime) {
    if (autoTime) {
      return input.limitedAccount
        ? t(
            'components.native-chat.usageLimitActions.statusAccountOutOfQuotaAuto',
            '{{account}} is out of quota until {{time}}. Orca will continue this chat at {{autoTime}}.',
            { account: input.limitedAccount, time: manualTime, autoTime }
          )
        : t(
            'components.native-chat.usageLimitActions.statusUnnamedAccountOutOfQuotaAuto',
            'That account is out of quota until {{time}}. Orca will continue this chat at {{autoTime}}.',
            { time: manualTime, autoTime }
          )
    }
    return input.limitedAccount
      ? t(
          'components.native-chat.usageLimitActions.statusAccountOutOfQuota',
          '{{account}} is out of quota until {{time}}.',
          { account: input.limitedAccount, time: manualTime }
        )
      : t(
          'components.native-chat.usageLimitActions.statusUnnamedAccountOutOfQuota',
          'That account is out of quota until {{time}}.',
          { time: manualTime }
        )
  }
  if (autoTime && sameTime) {
    return t(
      'components.native-chat.usageLimitAutoContinue.scheduled',
      'Orca will continue this chat at {{time}}.',
      { time: autoTime }
    )
  }
  if (autoTime) {
    return t(
      'components.native-chat.usageLimitActions.statusCanContinueAtAuto',
      'You can continue at {{time}}. Orca will continue this chat at {{autoTime}}.',
      { time: manualTime, autoTime }
    )
  }
  return auto?.kind === 'cancelled'
    ? t(
        'components.native-chat.usageLimitActions.statusCanContinueAtNoAuto',
        "You can continue at {{time}}. Orca won't continue this chat automatically.",
        { time: manualTime }
      )
    : t(
        'components.native-chat.usageLimitActions.statusCanContinueAt',
        'You can continue at {{time}}.',
        { time: manualTime }
      )
}

/** A clock time that wraps as one piece, so "6:04" and "PM" never land on separate lines. */
function unbroken(time: string | null): string | null {
  return time ? time.replace(/ /g, '\u00A0') : null
}

function subline(input: UsageLimitRowWordsInput, t: Translate): string | null {
  const { phase } = input
  const manualTime = unbroken(input.manualTime)
  const autoTime = unbroken(input.autoTime)
  // Ready shows no time (even if auto-continue is scheduled; cancel lives in More actions).
  if (phase === 'ready') {
    return null
  }
  if (phase === 'unknown') {
    return autoTime
      ? t('components.native-chat.usageLimitActions.autoAt', 'Auto at {{time}}', {
          time: autoTime
        })
      : null
  }
  if (input.limitedAccount !== undefined && manualTime) {
    if (autoTime) {
      return input.limitedAccount
        ? t(
            'components.native-chat.usageLimitActions.accountOutOfQuotaAuto',
            '{{account}} is out of quota until {{time}} · Auto at {{autoTime}}',
            { account: input.limitedAccount, time: manualTime, autoTime }
          )
        : t(
            'components.native-chat.usageLimitActions.unnamedAccountOutOfQuotaAuto',
            'That account is out of quota until {{time}} · Auto at {{autoTime}}',
            { time: manualTime, autoTime }
          )
    }
    return input.limitedAccount
      ? t(
          'components.native-chat.usageLimitActions.accountOutOfQuota',
          '{{account}} is out of quota until {{time}}',
          { account: input.limitedAccount, time: manualTime }
        )
      : t(
          'components.native-chat.usageLimitActions.unnamedAccountOutOfQuota',
          'That account is out of quota until {{time}}',
          { time: manualTime }
        )
  }
  if (autoTime) {
    return t('components.native-chat.usageLimitActions.autoAt', 'Auto at {{time}}', {
      time: autoTime
    })
  }
  return manualTime
    ? t('components.native-chat.usageLimitActions.backAt', 'Back at {{time}}', {
        time: manualTime
      })
    : null
}

/** What a usage-limit row says: its title, the line under it, and what a screen reader hears. */
export function usageLimitRowWords(
  input: UsageLimitRowWordsInput,
  t: Translate
): UsageLimitRowWords {
  const status = accessibleStatus(input, t)
  return {
    title:
      input.phase !== 'ready'
        ? t('components.native-chat.usageLimitActions.titleLimitHit', '{{agent}} limit hit', {
            agent: input.agent
          })
        : input.usageAgain
          ? t('components.native-chat.usageLimitActions.titleIsBack', '{{agent}} is back', {
              agent: input.agent
            })
          : t(
              'components.native-chat.usageLimitActions.titleCanContinueNow',
              '{{agent}} can continue now',
              { agent: input.agent }
            ),
    subline: subline(input, t),
    summary: t('components.native-chat.usageLimitActions.srSummary', '{{sentence}} {{status}}', {
      sentence: input.sentence,
      status
    })
  }
}
