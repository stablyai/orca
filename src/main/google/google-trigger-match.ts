// Which Gmail and Calendar rules listen where, and the run event each new mail or coming meeting
// starts. Everything the sender or organizer wrote goes into the event's quoted fields.
import type { AutomationRunEvent } from '#shared/automation-event-triggers'
import { isGoogleTrigger, type AutomationGoogleTrigger } from '#shared/automation-google-triggers'
import type { Automation } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import { mailboxAddresses } from '#shared/google/email-address-list'
import {
  botGoogleAccess,
  botGoogleDefault,
  botMayUseGoogleAccount,
  googleEmailKey,
  type GoogleDefaultRead
} from '#shared/google/google-bot-accounts'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import type { UpcomingEvent } from './calendar/google-calendar-changes'
import type { GoogleDefaultAccount } from './google-credential-store'
import type { NewMail } from './google-gmail-changes'
import { senderAddress } from './google-gmail-sender-check'

type GmailRule = Extract<AutomationGoogleTrigger, { source: 'gmail' }>
export type CalendarRule = Extract<AutomationGoogleTrigger, { source: 'calendar' }>

export type GoogleRuleTarget<Rule extends AutomationGoogleTrigger = AutomationGoogleTrigger> = {
  automationId: string
  botId: string
  account: string
  rule: Rule
}

type GoogleRuleAccounts = readonly (string | { unavailable: string })[] | null

export type GoogleRuleSources = {
  automations(): readonly Pick<Automation, 'id' | 'enabled' | 'bot' | 'on'>[]
  bots(): readonly Pick<Bot, 'id' | 'google' | 'googleAccounts'>[]
  /** Accounts signed in here that Google still accepts, and those that can't be used for now (signed
   *  out by Google, or unreadable). Null when the list itself can't be read. */
  accounts(): GoogleRuleAccounts | Promise<GoogleRuleAccounts>
  /** Where a rule without an account listens. */
  defaultAccount(): Promise<GoogleDefaultAccount>
}

export async function currentGoogleRuleTargets(sources: GoogleRuleSources): Promise<{
  fallback: GoogleDefaultAccount
  /** Every account signed in here, usable now or not; null when unknown. */
  signedIn: string[] | null
  targets: GoogleRuleTarget[]
}> {
  const fallback = await sources.defaultAccount()
  const listed = await sources.accounts()
  const connected = (listed ?? []).filter((entry) => typeof entry === 'string')
  return {
    fallback,
    signedIn:
      listed?.map((entry) => (typeof entry === 'string' ? entry : entry.unavailable)) ?? null,
    targets: googleRuleTargets(sources.automations(), sources.bots(), connected, fallback)
  }
}

/**
 * The enabled bot automations' Google rules on accounts connected here that the bot may use, for bots
 * whose owner turned Google on. A rule without an account listens on the bot's default, while connected.
 */
export function googleRuleTargets(
  automations: readonly Pick<Automation, 'id' | 'enabled' | 'bot' | 'on'>[],
  bots: readonly Pick<Bot, 'id' | 'google' | 'googleAccounts'>[],
  accounts: readonly string[],
  defaultAccount: GoogleDefaultRead
): GoogleRuleTarget[] {
  const connected = new Set(accounts.map(googleEmailKey))
  return automations.flatMap((automation) => {
    const botId = automation.bot?.botId
    const bot = bots.find((entry) => entry.id === botId)
    if (!automation.enabled || !botId || bot?.google !== true) {
      return []
    }
    const access = botGoogleAccess(bot)
    const read = botGoogleDefault(access, defaultAccount)
    const fallback = 'email' in read ? read.email : null
    return (automation.on ?? []).flatMap((rule) => {
      if (!isGoogleTrigger(rule)) {
        return []
      }
      const account = rule.account ? googleEmailKey(rule.account) : fallback
      return account && connected.has(account) && botMayUseGoogleAccount(access, account)
        ? [{ automationId: automation.id, botId, account, rule }]
        : []
    })
  })
}

/** Whether the target's bot may still use its account, read at fire time: a Calendar timer or a slow
 *  Gmail read can outlast the account's removal from the bot. */
export function googleTargetStillAllowed(
  bots: readonly Pick<Bot, 'id' | 'google' | 'googleAccounts'>[],
  target: Pick<GoogleRuleTarget, 'botId' | 'account'>
): boolean {
  const bot = bots.find((entry) => entry.id === target.botId)
  return bot !== undefined && botMayUseGoogleAccount(botGoogleAccess(bot), target.account)
}

/** Why rules without an account (on bots with Google on) can't listen now, or null while they can. */
export function accountlessRulesPausedBy(
  fallback: GoogleDefaultAccount,
  automations: readonly Pick<Automation, 'enabled' | 'bot' | 'on'>[],
  bots: readonly Pick<Bot, 'id' | 'google' | 'googleAccounts'>[]
): string | null {
  // The same rule googleRuleTargets follows: paused only where the bot's own default is unreadable.
  for (const automation of automations) {
    const bot = bots.find((entry) => entry.id === automation.bot?.botId)
    if (
      !automation.enabled ||
      !bot ||
      !(automation.on ?? []).some((rule) => isGoogleTrigger(rule) && !rule.account)
    ) {
      continue
    }
    const read = botGoogleDefault(botGoogleAccess(bot), fallback)
    if ('unreadable' in read) {
      return read.unreadable
    }
  }
  return null
}

export function isGmailTarget(target: GoogleRuleTarget): target is GoogleRuleTarget<GmailRule> {
  return target.rule.source === 'gmail'
}

export function isCalendarTarget(
  target: GoogleRuleTarget
): target is GoogleRuleTarget<CalendarRule> {
  return target.rule.source === 'calendar'
}

// An entry with @ is one address, or everyone at exactly that domain when it starts with it; without,
// a domain and its subdomains.
function addressMatches(address: string, wanted: string): boolean {
  if (wanted.startsWith('@')) {
    return address.endsWith(wanted)
  }
  if (wanted.includes('@')) {
    return address === wanted
  }
  const domain = address.slice(address.lastIndexOf('@') + 1)
  return domain === wanted || domain.endsWith(`.${wanted}`)
}

export function gmailRuleMatches(
  rule: GmailRule,
  mail: NewMail,
  labelIds: ReadonlyMap<string, string> | null
): boolean {
  if (rule.from?.length) {
    const sender = senderAddress(mail.from)
    // A forged sender must never start a run, so a from= rule needs Gmail's domain check.
    if (!sender || !mail.senderVerified || !rule.from.some((w) => addressMatches(sender, w))) {
      return false
    }
  }
  if (rule.to?.length) {
    const recipients = mailboxAddresses(`${mail.to}, ${mail.cc}`)
    if (!recipients.some((address) => rule.to?.some((w) => addressMatches(address, w)))) {
      return false
    }
  }
  if (rule.subjectContains) {
    const query = toComposedSearchQuery(foldSearchText(rule.subjectContains))
    if (!includesComposedSearchText(foldSearchText(mail.subject), query)) {
      return false
    }
  }
  if (rule.label) {
    const id =
      labelIds?.get(rule.label.toLowerCase()) ??
      labelIds?.get(foldSearchText(rule.label)) ??
      rule.label
    if (!mail.labelIds.includes(id)) {
      return false
    }
  }
  return true
}

export function gmailRunEvent(
  target: GoogleRuleTarget<GmailRule>,
  mail: NewMail
): AutomationRunEvent {
  return {
    triggerId: target.rule.id,
    source: 'gmail',
    event: 'new_email',
    key: `gmail:${target.account}:${mail.id}`,
    // Later mail in the thread folds into its unfinished run.
    subject: `gmail:${target.account}:thread:${mail.threadId}`,
    occurredAt: mail.at,
    ...(mail.from ? { actor: mail.from } : {}),
    place: `Gmail (${target.account})`,
    url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(target.account)}#all/${mail.threadId}`,
    text: [`Subject: ${mail.subject || '(no subject)'}`, mail.snippet].filter(Boolean).join('\n'),
    google: { account: target.account, ref: `gmail:thread:${mail.threadId}` }
  }
}

/** When a meeting's "minutes before" comes; the rule fires once at or after it, never after it starts. */
export const calendarDueAt = (rule: CalendarRule, event: UpcomingEvent) =>
  event.startMs - rule.minutesBefore * 60_000

export function calendarRunEvent(
  target: GoogleRuleTarget<CalendarRule>,
  event: UpcomingEvent
): AutomationRunEvent {
  const { summary } = event
  return {
    triggerId: target.rule.id,
    source: 'calendar',
    event: 'starting_soon',
    key: `${summary.ref}:${target.account}:${event.startMs}:${target.rule.minutesBefore}`,
    occurredAt: calendarDueAt(target.rule, event),
    ...(event.organizer ? { actor: event.organizer } : {}),
    place: `Google Calendar (${target.account})`,
    ...(event.htmlLink ? { url: event.htmlLink } : {}),
    text: [
      summary.title,
      `Starts ${new Date(event.startMs).toISOString()}`,
      ...(summary.location ? [`Where: ${summary.location}`] : []),
      ...(summary.meetUrl ? [`Meet: ${summary.meetUrl}`] : []),
      ...(summary.attendees.length > 0 ? [`${summary.attendees.length} invited`] : [])
    ].join('\n'),
    google: { account: target.account, ref: summary.ref }
  }
}

export function groupGoogleTargets<T extends GoogleRuleTarget>(
  targets: T[],
  keyOf: (target: T) => string
): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const target of targets) {
    const key = keyOf(target)
    const group = groups.get(key)
    if (group) {
      group.push(target)
    } else {
      groups.set(key, [target])
    }
  }
  return groups
}
