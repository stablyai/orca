import type { Translate } from '@/i18n/use-translate'
import type { AgentSessionUsageLimitWindow } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { NativeChatUsageLimitAutoContinueState } from './native-chat-usage-limit-auto-continue-setting'

/** unknown: no time to wait for. waiting: before Continue applies. ready: Continue applies now.
 *  picked: Continue tries an account the person picked, with no known room. */
export type UsageLimitPhase = 'unknown' | 'waiting' | 'ready' | 'picked'

type UsageLimitRowWordsInput = {
  phase: UsageLimitPhase
  /** The provider's own reset has passed. Continue can apply sooner (an account switch), when
   *  the account may still be spent, so only this claims the limit has reset. */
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
  /** Which limit it was; unset when the host did not say. */
  window?: AgentSessionUsageLimitWindow
  /** Set when the limit is one model's own; `family` names it when the limit says which. */
  modelLimit?: { family?: string }
}

type UsageLimitRowWords = {
  title: string
  /** The wait's time only; none once Continue applies. */
  subline: string | null
  /** Full date+time shown in a tooltip over `subline` when the short form omits the date. */
  sublineTooltip: string | null
  /** What the dock's live region says in place of the title and subline. */
  summary: string
}

function accessibleStatus(input: UsageLimitRowWordsInput, t: Translate): string | null {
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
  if (phase === 'picked') {
    return hasAuto
      ? t(
          'components.native-chat.usageLimitAutoContinue.scheduled',
          'Orca will continue this chat at {{time}}.',
          { time: autoTimeFor('components.native-chat.usageLimitAutoContinue.scheduled') }
        )
      : null
  }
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
  if (phase === 'unknown' || phase === 'picked') {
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

function limitHitTitle(input: UsageLimitRowWordsInput, t: Translate): string {
  if (!input.modelLimit) {
    return t('components.native-chat.usageLimitActions.titleLimitHit', 'Account limit hit')
  }
  return input.modelLimit.family
    ? t('components.native-chat.usageLimitActions.titleModelLimitHit', '{{model}} limit hit', {
        model: input.modelLimit.family
      })
    : t('components.native-chat.usageLimitActions.titleUnnamedModelLimitHit', 'Model limit hit')
}

/** Names no model: the host may not say which, and the chat may be on another by now. */
function limitResetTitle(input: UsageLimitRowWordsInput, t: Translate): string {
  const { agent } = input
  switch (input.window) {
    case 'session':
      return t(
        'components.native-chat.usageLimitActions.titleSessionReset',
        "{{agent}}'s session limit has reset",
        { agent }
      )
    case 'weekly':
      return t(
        'components.native-chat.usageLimitActions.titleWeeklyReset',
        "{{agent}}'s weekly limit has reset",
        { agent }
      )
    case 'weeklyModel':
      return t(
        'components.native-chat.usageLimitActions.titleWeeklyModelReset',
        "{{agent}}'s weekly model limit has reset",
        { agent }
      )
    case 'credits':
      return t(
        'components.native-chat.usageLimitActions.titleCreditsReset',
        "{{agent}}'s extra usage limit has reset",
        { agent }
      )
    case undefined:
      return t(
        'components.native-chat.usageLimitActions.titleLimitReset',
        "{{agent}}'s limit has reset",
        { agent }
      )
  }
}

/** What a usage-limit row says: its title, the line under it, and what a screen reader hears. */
export function usageLimitRowWords(
  input: UsageLimitRowWordsInput,
  t: Translate
): UsageLimitRowWords {
  // A time ending in an abbreviation ("2:30 p. m.") already closes its sentence.
  const status = accessibleStatus(input, t)?.replace(/(?<!\.)\.\.(?=\s|$)/g, '.')
  const shownSubline = subline(input, t)
  return {
    title:
      input.phase !== 'ready'
        ? limitHitTitle(input, t)
        : input.usageAgain
          ? limitResetTitle(input, t)
          : t(
              'components.native-chat.usageLimitActions.titleCanContinueNow',
              '{{agent}} can continue now',
              { agent: input.agent }
            ),
    subline: shownSubline.text,
    sublineTooltip: shownSubline.tooltip,
    summary: status
      ? t('components.native-chat.usageLimitActions.srSummary', '{{sentence}} {{status}}', {
          sentence: input.sentence,
          status
        })
      : input.sentence
  }
}
