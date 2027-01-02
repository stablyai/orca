// The Gmail and Calendar checks behind bots' Google rules. It rides the host's automation tick (about a
// minute) on the computer that holds the sign-ins, checks only accounts an enabled rule listens on, and
// hands each match to the same event path the cloud's Slack, GitHub and Linear deliveries take, which
// drops repeats.
import { DeliverAgainError } from '#shared/connectors/deliver-again-error'
import type { AutomationRunEvent } from '#shared/automation-event-triggers'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import type { EventSkip } from '../automations/automation-trigger-runs'
import { GoogleToolError, type GoogleApi } from './google-api-client'
import type { UpcomingEvent } from './calendar/google-calendar-changes'
import { GoogleCalendarSchedules } from './calendar/google-calendar-schedules'
import { runCurrentCalendarTimer, timerTarget } from './calendar/google-calendar-timers'
import {
  gmailChangesSince,
  gmailHistoryNow,
  gmailLabelIds,
  readNewMail,
  type NewMail
} from './google-gmail-changes'
import {
  accountlessRulesPausedBy,
  calendarDueAt,
  calendarRunEvent,
  currentGoogleRuleTargets,
  gmailRuleMatches,
  gmailRunEvent,
  googleRuleTargets,
  googleTargetStillAllowed,
  groupGoogleTargets,
  isCalendarTarget,
  isGmailTarget,
  type CalendarRule,
  type GoogleRuleSources,
  type GoogleRuleTarget
} from './google-trigger-match'
import { listenerAccount, listenerKey, type GoogleTriggerState } from './google-trigger-state'

const MAX_BACKOFF_MS = 30 * 60_000
const RATE_LIMIT_BACKOFF_MS = 60_000
const ERROR_BACKOFF_MS = 5 * 60_000
const MAX_REMEMBERED_FIRES = 500
// An automation starts on at most this many new messages a check; a flood past it is skipped, never queued.
const MAX_NEW_MAIL_PER_AUTOMATION = 50
const MAIL_READ_BATCH = 50
// Gmail allows an account about 300 of these reads a minute; a check needing more would fail on every retry.
const MAX_MAIL_READS_PER_CHECK = 200

type Timer = ReturnType<typeof setTimeout>

export type GoogleTriggerCheckerDeps = GoogleRuleSources & {
  api(account: string): GoogleApi | Promise<GoogleApi>
  runForEvent(automationId: string, event: AutomationRunEvent, skip?: EventSkip): Promise<unknown>
  readState(): GoogleTriggerState
  writeState(state: GoogleTriggerState): void
  now(): number
  tickMs: number
  setTimer?(run: () => void | Promise<void>, ms: number): Timer
  clearTimer?(timer: Timer): void
}

export class GoogleTriggerChecker {
  private checking = false
  private stopped = false
  private readonly backoff = new Map<string, { until: number; failures: number }>()
  private readonly schedules = new GoogleCalendarSchedules()
  /** Each pending Calendar timer, with the rule and account it was set for. */
  private readonly timers = new Map<string, { timer: Timer; target: string }>()
  private readonly fired = new Set<string>()
  private readonly calendarEventsSeenBeforeStart = new Map<string, string>()
  /** Reminders whose bot is being moved: due until they ran, also once the meeting has started. */
  private readonly owed = new Map<
    string,
    { target: GoogleRuleTarget<CalendarRule>; event: AutomationRunEvent }
  >()
  private warnedUnreadableDefault = false
  /** The default account when last readable; undefined until then. */
  private lastDefault: string | null | undefined

  constructor(private readonly deps: GoogleTriggerCheckerDeps) {}

  /** One check, unless the last is still running. */
  tick(): Promise<void> {
    if (this.checking || this.stopped) {
      return Promise.resolve()
    }
    this.checking = true
    return this.check()
      .catch((error: unknown) => console.warn('[google] trigger check failed', error))
      .finally(() => {
        this.checking = false
        if (this.stopped) {
          this.clearCaches()
        }
      })
  }

  stop(): void {
    this.stopped = true
    for (const { timer } of this.timers.values()) {
      ;(this.deps.clearTimer ?? clearTimeout)(timer)
    }
    this.timers.clear()
    if (!this.checking) {
      this.clearCaches()
    }
  }

  private clearCaches(): void {
    this.backoff.clear()
    this.schedules.clear()
    this.fired.clear()
    this.calendarEventsSeenBeforeStart.clear()
    this.owed.clear()
  }

  private async check(): Promise<void> {
    const { fallback, signedIn, targets } = await currentGoogleRuleTargets(this.deps)
    // Once per stretch, not every tick: rules without an account wait for a readable default.
    const paused = accountlessRulesPausedBy(fallback, this.deps.automations(), this.deps.bots())
    if (paused && !this.warnedUnreadableDefault) {
      console.warn(`[google] rules without an account are paused: ${paused}`)
    }
    this.warnedUnreadableDefault = paused !== null
    const state = this.deps.readState()
    const before = JSON.stringify(state)
    const now = this.deps.now()
    // No default beside signed-in accounts means the list failed under that read, not that there is none.
    if ('email' in fallback && (fallback.email !== null || signedIn?.length === 0)) {
      this.lastDefault = fallback.email
    }
    const coming = this.waitingTargets(
      signedIn ?? [
        ...Object.keys(state.accounts),
        ...Object.keys(state.listeners).map(listenerAccount)
      ]
    )
    const waiting = coming.filter(isGmailTarget)
    this.trackListeners(state, targets, waiting, now)
    this.dropStaleTimers(targets)
    this.schedules.prune(now)
    for (const [id, { target, event }] of this.owed) {
      const find = (among: GoogleRuleTarget[]) =>
        among.filter(isCalendarTarget).find((each) => timerTarget(each) === timerTarget(target))
      const current = find(targets)
      if (current ? await this.fire(current, event) : signedIn && !find(coming)) {
        this.owed.delete(id)
      }
    }
    const accounts = groupGoogleTargets(targets, (target) => target.account)
    const waitingAccounts = new Set(waiting.map((target) => target.account))
    // A checker runs only while a rule listens; with none, the next one starts from now.
    for (const [account, saved] of Object.entries(state.accounts)) {
      if (!accounts.has(account)) {
        for (const id of Object.keys(saved.calendars ?? {})) {
          this.schedules.forget(account, id)
        }
        delete saved.calendars
        if (!saved.historyId || !waitingAccounts.has(account)) {
          delete state.accounts[account]
        }
      }
    }
    for (const [account, mine] of accounts) {
      const gmail = mine.filter(isGmailTarget)
      const calendar = mine.filter(isCalendarTarget)
      if (gmail.length === 0) {
        if (!waitingAccounts.has(account)) {
          delete state.accounts[account]?.historyId
        }
      } else {
        await this.guarded(account, 'gmail', now, () => this.checkGmail(account, gmail, state, now))
      }
      await this.guarded(account, 'calendar', now, () =>
        this.checkCalendar(account, calendar, state, now)
      )
    }
    if (JSON.stringify(state) !== before) {
      this.deps.writeState(state)
    }
  }

  // A rule that moved to another account (its own, or the default changed) or stopped listening
  // drops its old timers and forgets the meetings it saw.
  private dropStaleTimers(targets: GoogleRuleTarget[]): void {
    const current = new Set(targets.filter(isCalendarTarget).map(timerTarget))
    for (const [id, entry] of this.timers) {
      if (!current.has(entry.target)) {
        ;(this.deps.clearTimer ?? clearTimeout)(entry.timer)
        this.timers.delete(id)
      }
    }
    for (const [id, seenFor] of this.calendarEventsSeenBeforeStart) {
      if (!current.has(seenFor)) {
        this.calendarEventsSeenBeforeStart.delete(id)
      }
    }
  }

  /** Where the rules would listen if every signed-in account worked now. These keep their place, so
   *  what comes while an account waits for Reconnect or can't be read still starts a run later. */
  private waitingTargets(signedIn: string[]): GoogleRuleTarget[] {
    // With the default never read, any account may be it. This only keeps places, it reads nothing.
    const defaults = this.lastDefault === undefined ? signedIn : [this.lastDefault]
    return defaults.flatMap((email) =>
      googleRuleTargets(this.deps.automations(), this.deps.bots(), signedIn, { email })
    )
  }

  private trackListeners(
    state: GoogleTriggerState,
    targets: GoogleRuleTarget[],
    waiting: GoogleRuleTarget[],
    now: number
  ) {
    const keyOf = (target: GoogleRuleTarget) => listenerKey(target.botId, target.account)
    const listening = new Set(targets.map(keyOf))
    const kept = new Set(waiting.map(keyOf))
    for (const key of listening) {
      state.listeners[key] ??= now
    }
    for (const key of Object.keys(state.listeners)) {
      if (!listening.has(key) && !kept.has(key)) {
        delete state.listeners[key]
      }
    }
  }

  // A rate limit or an outage pauses that account's service, longer each time, never the others.
  private async guarded(
    account: string,
    service: 'gmail' | 'calendar',
    now: number,
    check: () => Promise<void>
  ): Promise<void> {
    const key = `${account} ${service}`
    const paused = this.backoff.get(key)
    if (paused && now < paused.until) {
      return
    }
    try {
      await check()
      this.backoff.delete(key)
    } catch (error) {
      const failures = (paused?.failures ?? 0) + 1
      const limited = error instanceof GoogleToolError && error.status === 429
      const base = limited ? RATE_LIMIT_BACKOFF_MS : ERROR_BACKOFF_MS
      this.backoff.set(key, {
        failures,
        until: now + Math.min(base * 2 ** (failures - 1), MAX_BACKOFF_MS)
      })
      if (failures === 1) {
        console.warn(`[google] ${service} check for ${account} failed; backing off`, error)
      }
    }
  }

  private async checkGmail(
    account: string,
    targets: GoogleRuleTarget<Extract<GoogleRuleTarget['rule'], { source: 'gmail' }>>[],
    state: GoogleTriggerState,
    now: number
  ): Promise<void> {
    const saved = (state.accounts[account] ??= {})
    const api = await this.deps.api(account)
    if (!saved.historyId) {
      saved.historyId = await gmailHistoryNow(api)
      return
    }
    const changes = await gmailChangesSince(api, saved.historyId)
    if (changes.kind === 'seeded') {
      saved.historyId = changes.historyId
      console.warn(`[google] Gmail history for ${account} expired; listening from now`)
      return
    }
    const unread = changes.added
    const neverRead = Math.max(0, unread.length - MAX_MAIL_READS_PER_CHECK)
    const newest = await readNewMail(api, unread.splice(-MAIL_READ_BATCH))
    // Fetched before the history point moves, so a failure here retries the same mail next check.
    const labels = targets.some((target) => target.rule.label) ? await gmailLabelIds(api) : null
    const withMatches = (entry: NewMail) => {
      const listening = targets.filter(
        (target) => entry.at >= (state.listeners[listenerKey(target.botId, account)] ?? now)
      )
      const matching = listening.filter((target) => gmailRuleMatches(target.rule, entry, labels))
      const unconfirmed = listening.filter(
        (target) =>
          !matching.some(({ automationId }) => automationId === target.automationId) &&
          gmailRuleMatches(target.rule, { ...entry, senderVerified: true }, labels)
      )
      return { entry, matching, unconfirmed }
    }
    // Matched once per batch, between reads, so a long catch-up never blocks the main process longer.
    let mail = newest.map(withMatches)
    const automationIds = [...new Set(targets.map((target) => target.automationId))]
    const matchedBy = (id: string) =>
      mail.filter(({ matching }) => matching.some(({ automationId }) => automationId === id))
    // Older mail is read only while an automation has room, so mail no rule wants never crowds out a match.
    while (
      unread.length > neverRead &&
      automationIds.some((id) => matchedBy(id).length < MAX_NEW_MAIL_PER_AUTOMATION)
    ) {
      const older = await readNewMail(api, unread.splice(-MAIL_READ_BATCH))
      mail = [...older.map(withMatches), ...mail]
    }
    mail.sort((a, b) => a.entry.at - b.entry.at)
    let pastLimit = 0
    const starting = new Map(
      automationIds.map((id) => {
        const mine = matchedBy(id)
        const kept = mine.slice(-MAX_NEW_MAIL_PER_AUTOMATION)
        pastLimit += mine.length - kept.length
        return [id, new Set(kept.map(({ entry }) => entry))]
      })
    )
    if (unread.length > 0 || pastLimit > 0) {
      console.warn(
        `[google] skipped older new messages for ${account}: ${unread.length} not read, ${pastLimit} matched past the limit`
      )
    }
    let started = true
    for (const { entry, matching, unconfirmed } of mail) {
      for (const target of matching) {
        if (starting.get(target.automationId)?.has(entry)) {
          started = (await this.fire(target, gmailRunEvent(target, entry))) && started
        }
      }
      for (const target of unconfirmed) {
        started = (await this.noteUnconfirmedSender(target, entry)) && started
      }
    }
    // Moves only once the batch is handed over, so a failed start sees the same mail next check.
    if (started) {
      saved.historyId = changes.historyId
    }
  }

  /** Only the missing sender check kept the mail out: its automation shows that and no more of it. */
  private noteUnconfirmedSender(
    target: Parameters<typeof gmailRunEvent>[0],
    mail: NewMail
  ): Promise<boolean> {
    const { triggerId, source, event, key, occurredAt, place } = gmailRunEvent(target, mail)
    const row = { triggerId, source, event, key, occurredAt, place }
    return this.fire(target, row, { skip: automationRunFailure('mailSenderNotConfirmed') })
  }

  private async checkCalendar(
    account: string,
    targets: GoogleRuleTarget<Extract<GoogleRuleTarget['rule'], { source: 'calendar' }>>[],
    state: GoogleTriggerState,
    now: number
  ): Promise<void> {
    const byCalendar = groupGoogleTargets(targets, (target) => target.rule.calendar ?? 'primary')
    const saved = state.accounts[account]?.calendars
    for (const id of Object.keys(saved ?? {})) {
      if (!byCalendar.has(id)) {
        this.schedules.forget(account, id)
        delete saved?.[id]
      }
    }
    if (byCalendar.size === 0) {
      delete state.accounts[account]?.calendars
      return
    }
    const api = await this.deps.api(account)
    const calendars = ((state.accounts[account] ??= {}).calendars ??= {})
    for (const [calendarId, mine] of byCalendar) {
      const events = await this.schedules.get(
        api,
        account,
        calendarId,
        (calendars[calendarId] ??= {}),
        now
      )
      for (const target of mine) {
        for (const event of events) {
          await this.fireWhenDue(target, event, now)
        }
      }
    }
  }

  // Due now fires now; due before the next check gets a timer, so it isn't up to a minute late.
  private async fireWhenDue(
    target: GoogleRuleTarget<Extract<GoogleRuleTarget['rule'], { source: 'calendar' }>>,
    event: UpcomingEvent,
    now: number
  ): Promise<void> {
    const runEvent = calendarRunEvent(target, event)
    // Per rule, so moving one rule never cancels a sibling's timer for the same meeting.
    const id = `${target.automationId} ${target.rule.id} ${runEvent.key}`
    if (now >= event.startMs) {
      if (!this.calendarEventsSeenBeforeStart.has(id)) {
        return
      }
    } else if (target.rule.minutesBefore === 0) {
      this.calendarEventsSeenBeforeStart.set(id, timerTarget(target))
      if (this.calendarEventsSeenBeforeStart.size > MAX_REMEMBERED_FIRES) {
        this.calendarEventsSeenBeforeStart.delete(
          this.calendarEventsSeenBeforeStart.keys().next().value ?? ''
        )
      }
    }
    const dueAt = calendarDueAt(target.rule, event)
    // Measured after the reads, so their time comes off the wait instead of making the run late.
    const wait = dueAt - this.deps.now()
    // Sleep or a slow read can outlast the lead time; only an at-start reminder may run after the start.
    const fireUnlessStarted = () =>
      target.rule.minutesBefore > 0 && this.deps.now() >= event.startMs
        ? undefined
        : this.fire(target, runEvent)
    if (wait <= 0) {
      await fireUnlessStarted()
      return
    }
    if (this.stopped || dueAt - now > this.deps.tickMs || this.timers.has(id)) {
      return
    }
    const expected = timerTarget(target)
    const timer = (this.deps.setTimer ?? setTimeout)(() => {
      this.timers.delete(id)
      return runCurrentCalendarTimer(this.deps, expected, () =>
        this.stopped ? undefined : fireUnlessStarted()
      )
    }, wait)
    timer.unref?.()
    this.timers.set(id, { timer, target: expected })
  }

  /** False when the run path failed, so the caller keeps its cursor and the next check retries. */
  private async fire(
    target: GoogleRuleTarget,
    event: AutomationRunEvent,
    skip?: EventSkip
  ): Promise<boolean> {
    const id = `${target.automationId} ${event.key}`
    if (this.fired.has(id) || !googleTargetStillAllowed(this.deps.bots(), target)) {
      return true
    }
    this.fired.add(id)
    if (this.fired.size > MAX_REMEMBERED_FIRES) {
      this.fired.delete(this.fired.values().next().value ?? '')
    }
    try {
      if (skip) {
        console.warn(`[google] automation ${target.automationId}: ${skip.skip.error}`)
      }
      await this.deps.runForEvent(target.automationId, event, skip)
      return true
    } catch (error) {
      // The run path drops repeats by key, so the next check can safely try again.
      this.fired.delete(id)
      if (error instanceof DeliverAgainError && isCalendarTarget(target)) {
        this.owed.set(id, { target, event })
      }
      console.warn('[google] could not start an automation run', error)
      return false
    }
  }
}
