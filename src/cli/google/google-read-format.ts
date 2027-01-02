// How `orca gmail|calendar|contacts` print their answers: Orca's own lines plain, everything a
// sender, organizer or author wrote fenced as content, the content capped, and paging lines after it.
import type {
  CalendarEventSummary,
  CalendarEventView,
  CalendarListView,
  CalendarsView,
  ContactsFindView,
  GmailReadView,
  GmailSenderCheck,
  GmailSearchView
} from '#shared/google/google-read-types'
import { inlineUntrusted, untrustedContent } from '#shared/quoted-text-fence'
import { formatFileSize } from '#shared/text/format-bytes'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { TOOL_OUTPUT_MAX_CHARS, truncationNote } from '#shared/tool-output-limits'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'

const SOURCE_NAMES: Record<ContactsFindView['people'][number]['source'], string> = {
  contacts: 'contacts',
  other: 'emailed before',
  directory: 'company directory'
}

function parts(epochMs: number, timeZone: string | undefined, omitYear?: string) {
  const date = new Date(epochMs)
  const shown = new Intl.DateTimeFormat('en-GB', {
    ...(timeZone ? { timeZone } : {}),
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    timeZoneName: 'longOffset'
  }).formatToParts(date)
  const get = (type: string) => shown.find((part) => part.type === type)?.value ?? ''
  const year = get('year')
  const day = [get('weekday'), get('day'), get('month')]
  if (year !== omitYear) {
    day.push(year)
  }
  const time = `${get('hour')}:${get('minute')}`
  const seconds = get('second')
  const ms = date.getMilliseconds()
  const fraction = ms ? `.${String(ms).padStart(3, '0')}` : ''
  return {
    year,
    day: day.join(' '),
    time,
    exactTime: seconds === '00' && !ms ? time : `${time}:${seconds}${fraction}`,
    offset: get('timeZoneName')
  }
}

/** "Tue 3 Nov 2026 14:05" in the zone, or this computer's for answers with no Now: line. */
export function formatWhenWithYear(epochMs: number, timeZone?: string): string {
  const { day, time } = parts(epochMs, timeZone)
  return `${day} ${time}`
}

/** Only dates in the year printed on the Now line can safely omit it. */
export function calendarClock({ now, timeZone }: Pick<CalendarListView, 'now' | 'timeZone'>) {
  const { year, day, time } = parts(now, timeZone)
  const when = (value: string) => parts(Date.parse(value), timeZone, year)
  const interval = (from: string, to: string, kind: 'range' | 'window') => {
    const start = when(from)
    const end = when(to)
    // A clock change can make a meeting look backwards or an hour longer than it is.
    const showOffsets = start.offset !== end.offset
    const timeOf = (at: typeof start) => {
      const value = kind === 'range' ? at.exactTime : at.time
      return showOffsets ? `${value} ${at.offset}` : value
    }
    if (kind === 'range' && start.day === end.day) {
      const separator = showOffsets ? ' – ' : '–'
      return `${start.day} ${timeOf(start)}${separator}${timeOf(end)}`
    }
    return `${start.day} ${timeOf(start)} – ${end.day} ${timeOf(end)}`
  }
  return {
    nowLine: `Now: ${day} ${time} ${timeZone}`,
    date: (value: string) => parts(Date.parse(`${value}T12:00:00Z`), 'UTC', year).day,
    window: (from: string, to: string) => interval(from, to, 'window'),
    range: (from: string, to: string) => interval(from, to, 'range')
  }
}

type CalendarClock = ReturnType<typeof calendarClock>

function eventTime(event: CalendarEventSummary, clock: CalendarClock): string {
  if (event.allDay) {
    const day = clock.date
    // An all-day event's end date is the day after it ends.
    const last = new Date(Date.parse(`${event.end}T12:00:00Z`) - 86_400_000)
      .toISOString()
      .slice(0, 10)
    return last > event.start
      ? `${day(event.start)} – ${day(last)}, all day`
      : `${day(event.start)}, all day`
  }
  return clock.range(event.start, event.end)
}

function replies(event: CalendarEventSummary): string | null {
  if (event.attendees.length === 0) {
    return null
  }
  const count = (response: string) =>
    event.attendees.filter((attendee) => attendee.response === response).length
  const shown = [
    [count('accepted'), 'yes'],
    [count('declined'), 'no'],
    [count('tentative'), 'maybe'],
    [count('needsAction'), 'waiting']
  ].flatMap(([n, word]) => (n ? [`${n} ${word}`] : []))
  return `${event.attendees.length} invited: ${shown.join(', ')}`
}

export function eventLine(event: CalendarEventSummary, clock: CalendarClock): string {
  return [
    event.ref,
    eventTime(event, clock),
    inlineUntrusted(event.title),
    ...(event.recurring ? ['repeats'] : []),
    ...(event.colorId ? [`color ${inlineUntrusted(event.colorId)}`] : []),
    ...(replies(event) ? [replies(event)] : []),
    ...(event.location ? [`at ${inlineUntrusted(event.location)}`] : []),
    ...(event.meetUrl ? [`Meet ${event.meetUrl}`] : [])
  ].join(' · ')
}

/** Fenced content, cut at the cap with Orca's note outside the fence. */
function cappedUntrusted(label: string, text: string, hint: string): string {
  if (text.length <= TOOL_OUTPUT_MAX_CHARS) {
    return untrustedContent(label, text)
  }
  const clipped = sliceAtCodeUnitLimit(text, TOOL_OUTPUT_MAX_CHARS)
  return `${untrustedContent(label, clipped)}\n${truncationNote(text.length, hint, clipped.length)}`
}

export function cliFlagArgument(flag: string, value: string): string {
  // A separate -h requests help and -- starts another flag. Quote the assignment whole for PowerShell.
  return value.startsWith('--') || value === '-h'
    ? quoteCliCommandArgument(`--${flag}=${value}`)
    : `--${flag} ${quoteCliCommandArgument(value)}`
}

export function cliPositionalArgument(flag: string, value: string): string {
  return value.startsWith('--') || value === '-h'
    ? quoteCliCommandArgument(`--${flag}=${value}`)
    : quoteCliCommandArgument(value)
}

export const accountFlag = (account: string, serverFlag?: string) =>
  ` ${cliFlagArgument('account', account)}${serverFlag ? ` ${serverFlag}` : ''}`

export function pageFlags(
  token: string,
  account: string,
  limit?: number,
  serverFlag?: string
): string {
  const size = limit === undefined ? '' : ` --limit ${limit}`
  return `${cliFlagArgument('page', token)}${size}${accountFlag(account, serverFlag)}`
}

export function formatGmailSearch(
  view: GmailSearchView,
  query: string,
  limit?: number,
  serverFlag?: string
): string {
  const leftOut = view.spamAndTrashLeftOut
    ? ['Spam and Trash were not searched; add in:anywhere to include them.']
    : []
  if (view.threads.length === 0) {
    return [`No mail for ${view.account} matches ${JSON.stringify(query)}.`, ...leftOut].join('\n')
  }
  const about = view.estimate !== undefined ? ` (about ${view.estimate})` : ''
  const lines = view.threads.map((thread) =>
    [
      `${thread.ref} · ${formatWhenWithYear(thread.at)} · ${inlineUntrusted(thread.from)} · ${thread.messages} message${thread.messages === 1 ? '' : 's'}${thread.unread ? ', unread' : ''}`,
      `  ${inlineUntrusted(thread.subject) || '(no subject)'}`,
      ...(thread.snippet ? [`  ${inlineUntrusted(thread.snippet, 300)}`] : [])
    ].join('\n')
  )
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return [
    `${view.threads.length} thread${view.threads.length === 1 ? '' : 's'} for ${view.account}${about}, times in ${zone}; \`${resolveInvokedCliCommand()} gmail read <ref>${accountFlag(view.account, serverFlag)}\` opens one.`,
    cappedUntrusted(
      'senders, subjects and snippets as the mail has them',
      lines.join('\n'),
      'Narrow the search or pass a smaller --limit.'
    ),
    ...leftOut,
    ...(view.nextPageToken
      ? [
          `Next page: ${resolveInvokedCliCommand()} gmail search ${cliPositionalArgument('query', query)} ${pageFlags(view.nextPageToken, view.account, limit, serverFlag)}`
        ]
      : [])
  ].join('\n')
}

function senderLine(check: GmailSenderCheck | null | undefined): string[] {
  if (!check) {
    return check === null
      ? [
          "[Orca: could not confirm the sender from Gmail's checks; the From address may not be who wrote this]"
        ]
      : []
  }
  const how = check.by === 'dmarc' ? 'it passed DMARC' : 'it carries that domain’s DKIM signature'
  return [
    `[Orca: Gmail confirmed the sender’s domain, ${inlineUntrusted(check.domain, 120)}: ${how}]`
  ]
}

export function formatGmailRead(view: GmailReadView, ref: string, serverFlag?: string): string {
  // The reader budgets headers and attachment lines into its page, so this needs no cap.
  const messages = view.messages.map((message) => {
    const headers = [
      `From: ${message.from}`,
      `To: ${message.to}`,
      ...(message.cc ? [`Cc: ${message.cc}`] : []),
      `Date: ${formatWhenWithYear(message.at)}`
    ]
    const part = message.part
      ? [
          `[Orca: characters ${message.part.from}–${message.part.to} of ${message.part.of} in this message]`
        ]
      : []
    const unsent = `${message.ref} is a draft${message.draftInTrash ? ' in Trash' : ''}, not sent`
    const draft = message.draft
      ? [
          message.draftRef
            ? `[Orca: ${unsent}: ${message.draftRef}; revise it with ${resolveInvokedCliCommand()} gmail draft --draft ${message.draftRef}${accountFlag(view.account, serverFlag)}]`
            : `[Orca: ${unsent}]`
        ]
      : []
    return [
      ...draft,
      ...senderLine(message.senderCheck),
      untrustedContent(message.ref, [...headers, '', message.body || '(no text)'].join('\n')),
      ...part,
      ...message.attachments.map(
        (file) =>
          `[Orca: attachment ${file.ref}: ${inlineUntrusted(file.name, 120)}${file.type ? `, ${file.type}` : ''}${file.size === undefined ? '' : `, ${formatFileSize(file.size)}`}; --download ${file.ref}${accountFlag(view.account, serverFlag)} saves it]`
      )
    ].join('\n')
  })
  return [
    `${view.ref} in ${view.account}, times in ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
    untrustedContent('subject', sliceAtCodeUnitLimit(view.subject, 1_000) || '(no subject)'),
    ...messages,
    ...(view.nextOffset !== undefined
      ? [
          `More: ${resolveInvokedCliCommand()} gmail read ${cliPositionalArgument('ref', ref)} --offset ${view.nextOffset}${accountFlag(view.account, serverFlag)}`
        ]
      : [])
  ].join('\n')
}

export function formatCalendarList(view: CalendarListView, serverFlag?: string): string {
  const clock = calendarClock(view)
  const window = clock.window(view.from, view.to)
  const head = [
    clock.nowLine,
    `Calendar ${view.calendar.id} for ${view.account}, ${window}`,
    untrustedContent('calendar name', inlineUntrusted(view.calendar.name))
  ]
  if (view.events.length === 0) {
    return [...head, 'No events in that window.'].join('\n')
  }
  return [
    ...head,
    cappedUntrusted(
      'titles and places as their organizers wrote them',
      view.events.map((event) => eventLine(event, clock)).join('\n'),
      'Pick a shorter window with --from/--to.'
    ),
    `\`${resolveInvokedCliCommand()} calendar get <ref>${accountFlag(view.account, serverFlag)}\` shows one in full.`,
    ...(view.nextPageToken
      ? [
          `Next page: ${resolveInvokedCliCommand()} calendar list ${cliFlagArgument('calendar', view.calendar.id)} --from ${quoteCliCommandArgument(view.from)} --to ${quoteCliCommandArgument(view.to)} ${pageFlags(view.nextPageToken, view.account, undefined, serverFlag)}`
        ]
      : [])
  ].join('\n')
}

export function formatCalendarEvent(view: CalendarEventView): string {
  const { event } = view
  const clock = calendarClock(view)
  const people = event.attendees.map(
    (attendee) =>
      `  ${attendee.name ? `${inlineUntrusted(attendee.name, 80)} <${inlineUntrusted(attendee.email, 120)}>` : inlineUntrusted(attendee.email, 120)}: ${attendee.response === 'needsAction' ? 'waiting' : attendee.response}${attendee.organizer ? ' (organizer)' : ''}${attendee.self ? ' (you)' : ''}`
  )
  return [
    clock.nowLine,
    `${event.ref} on calendar ${view.calendar.id} for ${view.account}`,
    cappedUntrusted(
      'the event, its calendar and people as their owners wrote them',
      [
        event.title,
        eventTime(event, clock) + (event.recurring ? ' (repeats)' : ''),
        `Calendar: ${view.calendar.name}`,
        ...(event.colorId ? [`Color ID: ${event.colorId}`] : []),
        ...(event.location ? [`Where: ${event.location}`] : []),
        ...(event.organizer ? [`Organizer: ${event.organizer}`] : []),
        ...(people.length > 0 ? ['People:', ...people] : []),
        ...(event.description ? ['', event.description] : [])
      ].join('\n'),
      'The description is long; open the event link for the rest.'
    ),
    ...(event.meetUrl ? [`Meet: ${event.meetUrl}`] : []),
    ...(event.htmlLink ? [`Open: ${event.htmlLink}`] : [])
  ].join('\n')
}

export function formatCalendars(view: CalendarsView): string {
  return [
    calendarClock(view).nowLine,
    cappedUntrusted(
      'calendar names as their owners wrote them',
      view.calendars
        .map(
          (calendar) =>
            `${calendar.id}  ${inlineUntrusted(calendar.name)}${calendar.primary ? ' (primary)' : ''} · ${calendar.access}`
        )
        .join('\n'),
      'Pick one by id with --calendar.'
    ),
    'Pass one to --calendar by id or name.'
  ].join('\n')
}

export function formatContacts(view: ContactsFindView): string {
  const skipped = view.skipped.map(
    (entry) =>
      `[Orca: ${SOURCE_NAMES[entry.source]} not searched: ${inlineUntrusted(entry.reason)}]`
  )
  if (view.people.length === 0) {
    return [`Nobody named ${JSON.stringify(view.query)} for ${view.account}.`, ...skipped].join(
      '\n'
    )
  }
  return [
    `${view.people.length} found for ${view.account}`,
    cappedUntrusted(
      'names and titles as the people or their senders wrote them',
      view.people
        .map(
          (person) =>
            `${inlineUntrusted(person.name, 80)} <${person.emails.map((email) => inlineUntrusted(email, 120)).join('>, <')}>${person.title ? ` · ${inlineUntrusted(person.title, 80)}` : ''} · ${SOURCE_NAMES[person.source]}`
        )
        .join('\n'),
      'Search a fuller name.'
    ),
    ...skipped
  ].join('\n')
}
