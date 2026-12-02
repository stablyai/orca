import type { Translate } from '@/i18n/use-translate'
import type { NativeChatUsageLimitAutoContinueState } from './native-chat-usage-limit-auto-continue-setting'
import type { NextAccountInOrder } from '../../../../../shared/agent-accounts/next-account-in-order'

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
  /** Short visible time for when Continue applies (e.g. "1:13 AM" today, "Mon 1:13 AM" another day). */
  manualTime: string | null
  /** True when `manualTime` falls on today's local calendar day (uses "at" in English). */
  manualToday?: boolean
  /** Full date+time for `manualTime` (used for tooltip and fallback when `formatManualFullTime` is absent). */
  manualFullTime?: string | null
  /** Formats `manualAt` using the exact SR copy key's resolved locale so fallback copy matches its timestamp locale. */
  formatManualFullTime?: (copyKey: string) => string | null
  /** Short visible time for when Orca continues automatically. */
  autoTime: string | null
  /** True when `autoTime` falls on today's local calendar day (uses "at" in English). */
  autoToday?: boolean
  /** Full date+time for `autoTime` (used for tooltip and fallback when `formatAutoFullTime` is absent). */
  autoFullTime?: string | null
  /** Formats `scheduled.resetsAt` using the exact SR copy key's resolved locale. */
  formatAutoFullTime?: (copyKey: string) => string | null
  /** The schedule is exactly when Continue applies. */
  sameTime: boolean
  /** False while mutating controls (including Cancel) are disabled on a retained pending card. */
  actionable?: boolean
  /** The account the chat moved to, itself out of quota until `manualTime`. */
  limitedAccount?: string
  accountRecovery?: NextAccountInOrder
  accountBackAt?: number
  formatAccountTime?: (at: number, copyKey: string, short?: boolean) => string
}

export type UsageLimitRowWords = {
  title: string
  /** The wait's time only; none once Continue applies. */
  subline: string | null
  /** Full date+time shown in a tooltip over `subline` when the short form omits the date. */
  sublineTooltip: string | null
  /** What the dock's live region says in place of the title and subline. */
  summary: string
}

function accessibleStatus(input: UsageLimitRowWordsInput, t: Translate): string {
  const { phase, agent, auto, sameTime } = input
  const manualTimeFor = (key: string): string | null =>
    input.formatManualFullTime
      ? input.formatManualFullTime(key)
      : (input.manualFullTime ?? input.manualTime)
  const autoTimeFor = (key: string): string | null =>
    input.formatAutoFullTime
      ? input.formatAutoFullTime(key)
      : (input.autoFullTime ?? input.autoTime)
  const hasManual = (input.manualFullTime ?? input.manualTime) !== null
  const hasAuto = (input.autoFullTime ?? input.autoTime) !== null
  if (phase === 'unknown') {
    return hasAuto
      ? t(
          'components.native-chat.usageLimitActions.statusUnknownAuto',
          'Reset time unknown. Orca will continue this chat at {{time}}.',
          {
            time: autoTimeFor('components.native-chat.usageLimitActions.statusUnknownAuto')
          }
        )
      : t('components.native-chat.usageLimitActions.statusUnknown', 'Reset time unknown.')
  }
  // In ready, never assert an inaccurate clock time; only announce Cancel in More while enabled.
  const canAnnounceCancel =
    auto?.kind === 'scheduled' && !auto.cancelDisabled && input.actionable !== false
  if (phase === 'ready' && input.usageAgain) {
    return canAnnounceCancel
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
    return canAnnounceCancel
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
  if (input.limitedAccount !== undefined && hasManual) {
    if (hasAuto) {
      if (input.limitedAccount) {
        return t(
          'components.native-chat.usageLimitActions.statusAccountOutOfQuotaAuto',
          '{{account}} is out of quota until {{time}}. Orca will continue this chat at {{autoTime}}.',
          {
            account: input.limitedAccount,
            time: manualTimeFor(
              'components.native-chat.usageLimitActions.statusAccountOutOfQuotaAuto'
            ),
            autoTime: autoTimeFor(
              'components.native-chat.usageLimitActions.statusAccountOutOfQuotaAuto'
            )
          }
        )
      }
      return t(
        'components.native-chat.usageLimitActions.statusUnnamedAccountOutOfQuotaAuto',
        'That account is out of quota until {{time}}. Orca will continue this chat at {{autoTime}}.',
        {
          time: manualTimeFor(
            'components.native-chat.usageLimitActions.statusUnnamedAccountOutOfQuotaAuto'
          ),
          autoTime: autoTimeFor(
            'components.native-chat.usageLimitActions.statusUnnamedAccountOutOfQuotaAuto'
          )
        }
      )
    }
    if (input.limitedAccount) {
      return t(
        'components.native-chat.usageLimitActions.statusAccountOutOfQuota',
        '{{account}} is out of quota until {{time}}.',
        {
          account: input.limitedAccount,
          time: manualTimeFor('components.native-chat.usageLimitActions.statusAccountOutOfQuota')
        }
      )
    }
    return t(
      'components.native-chat.usageLimitActions.statusUnnamedAccountOutOfQuota',
      'That account is out of quota until {{time}}.',
      {
        time: manualTimeFor(
          'components.native-chat.usageLimitActions.statusUnnamedAccountOutOfQuota'
        )
      }
    )
  }
  if (hasAuto && sameTime) {
    return t(
      'components.native-chat.usageLimitAutoContinue.scheduled',
      'Orca will continue this chat at {{time}}.',
      { time: autoTimeFor('components.native-chat.usageLimitAutoContinue.scheduled') }
    )
  }
  if (hasAuto) {
    return t(
      'components.native-chat.usageLimitActions.statusCanContinueAtAuto',
      'You can continue at {{time}}. Orca will continue this chat at {{autoTime}}.',
      {
        time: manualTimeFor('components.native-chat.usageLimitActions.statusCanContinueAtAuto'),
        autoTime: autoTimeFor('components.native-chat.usageLimitActions.statusCanContinueAtAuto')
      }
    )
  }
  if (auto?.kind === 'cancelled') {
    return t(
      'components.native-chat.usageLimitActions.statusCanContinueAtNoAuto',
      "You can continue at {{time}}. Orca won't continue this chat automatically.",
      {
        time: manualTimeFor('components.native-chat.usageLimitActions.statusCanContinueAtNoAuto')
      }
    )
  }
  return t(
    'components.native-chat.usageLimitActions.statusCanContinueAt',
    'You can continue at {{time}}.',
    { time: manualTimeFor('components.native-chat.usageLimitActions.statusCanContinueAt') }
  )
}

/** A clock time that wraps as one piece, so "6:04" and "PM" never land on separate lines. */
function unbroken(time: string | null): string | null {
  return time ? time.replace(/ /g, '\u00A0') : null
}

function autoSubline(time: string, today: boolean, t: Translate): string {
  return today
    ? t('components.native-chat.usageLimitActions.autoAt', 'Auto at {{time}}', { time })
    : t('components.native-chat.usageLimitActions.autoOn', 'Auto {{time}}', { time })
}

function backSubline(time: string, today: boolean, t: Translate): string {
  return today
    ? t('components.native-chat.usageLimitActions.backAt', 'Back at {{time}}', { time })
    : t('components.native-chat.usageLimitActions.backOn', 'Back {{time}}', { time })
}

function accountWaitWords(input: UsageLimitRowWordsInput, t: Translate) {
  const recovery = input.accountRecovery
  const { accountBackAt, formatAccountTime } = input
  if (recovery?.kind === 'all-spent') {
    if (accountBackAt !== undefined && formatAccountTime) {
      const key = 'components.native-chat.usageLimitActions.allAccountsSpentUntil'
      return {
        text: t(
          'components.native-chat.usageLimitActions.allAccountsSpentUntil',
          'All {{agent}} accounts are out · first back {{time}}',
          {
            agent: input.agent,
            time: formatAccountTime(accountBackAt, key, true)
          }
        ),
        tooltip: formatAccountTime(accountBackAt, key)
      }
    }
    return {
      text: t(
        'components.native-chat.usageLimitActions.allAccountsSpent',
        'All {{agent}} accounts are out',
        { agent: input.agent }
      ),
      tooltip: null
    }
  }
  if (recovery?.kind === 'next-spent' && accountBackAt !== undefined && formatAccountTime) {
    const key = 'components.native-chat.usageLimitActions.accountOutOfQuota'
    return {
      text: t(
        'components.native-chat.usageLimitActions.accountOutOfQuota',
        '{{account}} is out of quota until {{time}}',
        {
          account: recovery.nextSpent.label,
          time: formatAccountTime(accountBackAt, key, true)
        }
      ),
      tooltip: formatAccountTime(accountBackAt, key)
    }
  }
  if (recovery?.kind === 'blocked') {
    return {
      text: t(
        'components.native-chat.usageLimitActions.accountUnavailable',
        'This chat cannot move to another account. Hand it off to another agent instead.'
      ),
      tooltip: null
    }
  }
  return null
}

function subline(
  input: UsageLimitRowWordsInput,
  t: Translate
): { text: string | null; tooltip: string | null } {
  const { phase } = input
  const manualTime = unbroken(input.manualTime)
  const autoTime = unbroken(input.autoTime)
  const manualToday = input.manualToday ?? true
  const autoToday = input.autoToday ?? true
  // Ready shows no time (even if auto-continue is scheduled; cancel lives in More actions).
  if (phase === 'ready') {
    return { text: null, tooltip: null }
  }
  if (phase === 'unknown') {
    return autoTime
      ? {
          text: autoSubline(autoTime, autoToday, t),
          tooltip: input.autoFullTime ?? input.autoTime
        }
      : { text: null, tooltip: null }
  }
  if (input.limitedAccount !== undefined && manualTime) {
    if (autoTime) {
      return {
        text: input.limitedAccount
          ? t(
              'components.native-chat.usageLimitActions.accountOutOfQuotaAuto',
              '{{account}} is out of quota until {{time}} · Auto at {{autoTime}}',
              { account: input.limitedAccount, time: manualTime, autoTime }
            )
          : t(
              'components.native-chat.usageLimitActions.unnamedAccountOutOfQuotaAuto',
              'That account is out of quota until {{time}} · Auto at {{autoTime}}',
              { time: manualTime, autoTime }
            ),
        tooltip: input.autoFullTime ?? input.manualFullTime ?? null
      }
    }
    return {
      text: input.limitedAccount
        ? t(
            'components.native-chat.usageLimitActions.accountOutOfQuota',
            '{{account}} is out of quota until {{time}}',
            { account: input.limitedAccount, time: manualTime }
          )
        : t(
            'components.native-chat.usageLimitActions.unnamedAccountOutOfQuota',
            'That account is out of quota until {{time}}',
            { time: manualTime }
          ),
      tooltip: input.manualFullTime ?? null
    }
  }
  if (autoTime) {
    return {
      text: autoSubline(autoTime, autoToday, t),
      tooltip: input.autoFullTime ?? input.autoTime
    }
  }
  return manualTime
    ? {
        text: backSubline(manualTime, manualToday, t),
        tooltip: input.manualFullTime ?? input.manualTime
      }
    : { text: null, tooltip: null }
}

/** What a usage-limit row says: its title, the line under it, and what a screen reader hears. */
export function usageLimitRowWords(
  input: UsageLimitRowWordsInput,
  t: Translate
): UsageLimitRowWords {
  const accountWait = accountWaitWords(input, t)
  const status = accessibleStatus(input, t)
  const shownSubline = accountWait ?? subline(input, t)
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
    subline: shownSubline.text,
    sublineTooltip: shownSubline.tooltip,
    summary: t('components.native-chat.usageLimitActions.srSummary', '{{sentence}} {{status}}', {
      sentence: input.sentence,
      status: accountWait ? `${accountWait.text} ${status}` : status
    })
  }
}
