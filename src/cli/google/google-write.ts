// `orca gmail draft|send|archive|label|mark-read`, `orca calendar create|update|delete|respond|
// suggest-time`: Google changes the host makes as a connected account; this prints them.
import { GMAIL_DRAFT_ATTACH_MAX_BYTES } from '../../shared/google/gmail-draft-request-budget'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../shared/remote-runtime/paired-request-budget'
import { splitAddresses } from '../../shared/google/email-address-list'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { readTextOrFileFlag } from '../arguments/command-body-input'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentNonBlankStringFlag,
  getPresentNonBlankRepeatedStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import {
  formatCalendarSuggest,
  formatCalendarWrite,
  formatGmailDraft,
  formatGmailModify,
  formatGmailSend,
  formatGmailTrashDraft
} from './google-write-format'
import { RuntimeClientError } from '../runtime/connection/types'
import { calendarTarget, callGoogle, googleCallParams } from './google-call'
import { attachedFile } from '../slack/slack-action-files'

type Flags = HandlerContext['flags']

/** Each value of a repeatable flag may also be comma-separated, split by `split`. */
function splitValues(flags: Flags, name: string, split: (value: string) => string[]): string[] {
  // Keep empty values (an unset variable) so they fail instead of silently dropping them.
  const values = getOptionalStringFlagAllowingEmpty(flags, name)?.split(REPEATED_FLAG_SEPARATOR)
  return (values ?? []).flatMap((value) => {
    const entries = split(value)
    // An empty list reads as "flag not given", so a draft revision would keep the old recipients.
    if (entries.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--${name} "${value}" doesn't list anything.`
      )
    }
    return entries
  })
}

/** Address flags only: --to a@x.com,b@x.com --to c@x.com. Commas inside a quoted name
 *  ("Lee, Sam" <s@x.com>) stay, and a group (`Team: a@x.com, b@x.com;`) gives its mailboxes. */
function addressList(flags: Flags, name: string): string[] {
  return splitValues(flags, name, splitAddresses)
}

/** Label names aren't addresses, so a colon (`Work: Urgent`) stays part of the name. */
function labelList(flags: Flags, name: string): string[] {
  return splitValues(flags, name, (value) =>
    value
      .split(',')
      .map((label) => label.trim())
      .filter(Boolean)
  )
}

function optional(
  flags: Flags,
  names: string[],
  read: (flags: Flags, name: string) => string | undefined = getOptionalStringFlag
): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = read(flags, name)
      return value === undefined ? [] : [[name, value]]
    })
  )
}

const on = (flags: Flags, name: string) => flags.get(name) === true

/** The flags every event write shares. */
async function eventFields(flags: Flags, cwd: string) {
  const body = await readTextOrFileFlag(flags, cwd, 'body', false)
  return {
    ...googleCallParams(flags),
    ...calendarTarget(flags),
    // A blank value (an unset shell variable) must fail, not read as omitted: an update would keep the old time.
    ...optional(flags, ['title', 'start', 'end', 'duration', 'tz'], getPresentNonBlankStringFlag),
    ...(body === undefined ? {} : { body }),
    with: addressList(flags, 'with'),
    ...(on(flags, 'all-day') ? { allDay: true } : {}),
    ...(on(flags, 'meet') ? { meet: true } : {}),
    notify: !on(flags, 'no-notify')
  }
}

async function modify(
  { flags, client, json }: HandlerContext,
  labels: { add: string[]; remove: string[] },
  done: 'archived' | 'marked read' | 'labelled'
) {
  const result = await callGoogle(client, 'google.gmail.modify', {
    ...googleCallParams(flags),
    refs: getPresentNonBlankRepeatedStringFlag(flags, 'ref'),
    ...labels
  })
  printResult(result, json, (view) => formatGmailModify(view, done))
}

export const GOOGLE_WRITE_HANDLERS: Record<string, CommandHandler> = {
  'gmail draft': async ({ flags, client, json, cwd }) => {
    const body = await readTextOrFileFlag(flags, cwd, 'body', false)
    const htmlBody = await readTextOrFileFlag(flags, cwd, 'html-file', false)
    // An empty ref (an unset shell variable) must fail, not fall through to a brand-new draft.
    const draft = getPresentStringFlag(flags, 'draft')
    const forward = getPresentStringFlag(flags, 'forward')
    const replyTo = getPresentStringFlag(flags, 'reply-to')
    if (body !== undefined && htmlBody !== undefined) {
      throw new RuntimeClientError('invalid_argument', 'Pass only one of --body, --body-file or --html-file.')
    }
    if (body === undefined && htmlBody === undefined && draft === undefined) {
      throw new RuntimeClientError('invalid_argument', 'Missing --body or --body-file')
    }
    const attachments: { name: string; data: string }[] = []
    // The files travel as base64 in one request, which a paired server caps; they share the cap.
    let room = GMAIL_DRAFT_ATTACH_MAX_BYTES
    for (const path of getPresentNonBlankRepeatedStringFlag(flags, 'attach')) {
      const file = await attachedFile(cwd, path, {
        maxBytes: room,
        verb: 'a draft (share a Drive link for bigger files)'
      })
      room -= Buffer.byteLength(file.data, 'base64')
      attachments.push(file)
    }
    const params = {
      ...googleCallParams(flags),
      to: addressList(flags, 'to'),
      cc: addressList(flags, 'cc'),
      bcc: addressList(flags, 'bcc'),
      // On a revision, --subject "" clears the old subject and omission keeps it.
      ...optional(
        flags,
        ['subject'],
        draft === undefined ? getOptionalStringFlag : getOptionalStringFlagAllowingEmpty
      ),
      ...(draft === undefined ? {} : { draft }),
      ...(forward === undefined ? {} : { forward }),
      ...(replyTo === undefined ? {} : { replyTo }),
      ...(on(flags, 'reply-all') ? { replyAll: true } : {}),
      ...(body === undefined ? {} : { body }),
      ...(htmlBody === undefined ? {} : { html: htmlBody }),
      attachments
    }
    // A long body beside files near the cap can still overflow the request.
    if (Buffer.byteLength(JSON.stringify(params)) > PAIRED_REQUEST_PARAMS_MAX_BYTES) {
      throw new RuntimeClientError(
        'invalid_argument',
        'The body and attachments together are too large for one draft; shorten the body or share the files as a Drive link.'
      )
    }
    const result = await callGoogle(client, 'google.gmail.draft', params)
    printResult(result, json, (view) => formatGmailDraft(view, followUpServerFlag(flags)))
  },
  'gmail send': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.gmail.send', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref')
    })
    printResult(result, json, formatGmailSend)
  },
  'gmail trash-draft': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.gmail.trashDraft', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref')
    })
    printResult(result, json, formatGmailTrashDraft)
  },
  'gmail archive': (context) => modify(context, { add: [], remove: ['inbox'] }, 'archived'),
  'gmail mark-read': (context) => modify(context, { add: [], remove: ['unread'] }, 'marked read'),
  'gmail label': async (context) =>
    modify(
      context,
      { add: labelList(context.flags, 'add'), remove: labelList(context.flags, 'remove') },
      'labelled'
    ),
  'calendar create': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle(client, 'google.calendar.create', {
      ...(await eventFields(flags, cwd)),
      ...optional(flags, ['where']),
      // An empty recurrence rule would silently create a one-off event.
      ...optional(flags, ['repeat'], getPresentNonBlankStringFlag)
    })
    printResult(result, json, formatCalendarWrite)
  },
  'calendar update': async ({ flags, client, json, cwd }) => {
    const result = await callGoogle(client, 'google.calendar.update', {
      ...(await eventFields(flags, cwd)),
      where: getOptionalStringFlagAllowingEmpty(flags, 'where'),
      ref: getRequiredStringFlag(flags, 'ref'),
      without: addressList(flags, 'without'),
      ...(on(flags, 'series') ? { series: true } : {})
    })
    printResult(result, json, formatCalendarWrite)
  },
  'calendar delete': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.calendar.delete', {
      ...googleCallParams(flags),
      ...calendarTarget(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      ...(on(flags, 'series') ? { series: true } : {}),
      notify: !on(flags, 'no-notify')
    })
    printResult(result, json, formatCalendarWrite)
  },
  'calendar respond': async ({ flags, client, json }) => {
    const result = await callGoogle<'google.calendar.respond', Record<string, unknown>>(
      client,
      'google.calendar.respond',
      {
        ...googleCallParams(flags),
        ...calendarTarget(flags),
        ref: getRequiredStringFlag(flags, 'ref'),
        answer: getRequiredStringFlag(flags, 'answer').toLowerCase(),
        ...(on(flags, 'series') ? { series: true } : {})
      }
    )
    printResult(result, json, formatCalendarWrite)
  },
  'calendar suggest-time': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.calendar.suggestTime', {
      ...googleCallParams(flags),
      with: addressList(flags, 'with'),
      duration: getRequiredStringFlag(flags, 'duration'),
      ...optional(flags, ['hours', 'from', 'to'])
    })
    printResult(result, json, (view) => formatCalendarSuggest(view, followUpServerFlag(flags)))
  }
}
