// `orca gmail search|read`, `orca calendar list|get`, `orca contacts find`: Google reads the host runs
// as a connected account; this prints them.
import { GMAIL_BODY_FORMATS, type GmailBodyFormat } from '#shared/google/google-read-types'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { calendarTarget, callGoogle, downloadFromGoogle, googleCallParams } from './google-call'
import {
  formatCalendarEvent,
  formatCalendarList,
  formatCalendars,
  formatContacts,
  formatGmailRead,
  formatGmailSearch
} from './google-read-format'
import { refuseForwardedShell, saveDownload } from '../slack/slack-action-files'
import { followUpServerFlag } from '../hosts/remote-server-selection'

export const GOOGLE_READ_HANDLERS: Record<string, CommandHandler> = {
  'gmail search': async ({ flags, client, json }) => {
    const query = getRequiredStringFlag(flags, 'query')
    const page = getOptionalStringFlag(flags, 'page')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const result = await callGoogle(client, 'google.gmail.search', {
      ...googleCallParams(flags),
      query,
      ...(page ? { pageToken: page } : {}),
      ...(limit !== undefined ? { limit } : {})
    })
    printResult(result, json, (view) =>
      formatGmailSearch(view, query, limit, followUpServerFlag(flags))
    )
  },
  'gmail read': async ({ flags, client, json, cwd }) => {
    const download = getOptionalStringFlag(flags, 'download')
    if (download) {
      refuseForwardedShell()
      const out = getPresentStringFlag(flags, 'out')
      const { reply, data } = await downloadFromGoogle(client, 'google.gmail.attachment', {
        ...googleCallParams(flags),
        ref: download
      })
      const file = reply.result
      const savedTo = await saveDownload(cwd, out, {
        id: file.ref.replaceAll(':', '-'),
        name: file.name,
        data
      })
      printResult(
        { ...reply, result: { ...file, savedTo } },
        json,
        () => `Saved ${file.name} to ${savedTo}`
      )
      return
    }
    const ref = getRequiredStringFlag(flags, 'ref')
    const offset = getOptionalNonNegativeIntegerFlag(flags, 'offset')
    const format = gmailBodyFormatFlag(flags)
    const result = await callGoogle(client, 'google.gmail.read', {
      ...googleCallParams(flags),
      ref,
      ...(offset !== undefined ? { offset } : {}),
      ...(format !== 'plain' ? { format } : {})
    })
    // Older hosts drop the unknown param and send their default text; never show that as HTML.
    if (format !== 'plain' && result.result.format !== format) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        `This Orca host does not support --format ${format}, so it answered with its default text instead. Update Orca on the host, or drop --format to read the default text deliberately.`
      )
    }
    printResult(result, json, (view) => formatGmailRead(view, ref, followUpServerFlag(flags)))
  },
  'calendar list': async ({ flags, client, json }) => {
    if (flags.get('calendars') === true) {
      const result = await callGoogle(client, 'google.calendar.calendars', googleCallParams(flags))
      printResult(result, json, formatCalendars)
      return
    }
    const optional = (name: string) => {
      const value = getOptionalStringFlag(flags, name)
      return value ? { [name]: value } : {}
    }
    const page = getOptionalStringFlag(flags, 'page')
    const result = await callGoogle(client, 'google.calendar.list', {
      ...googleCallParams(flags),
      ...calendarTarget(flags),
      ...optional('from'),
      ...optional('to'),
      ...(page ? { pageToken: page } : {})
    })
    printResult(result, json, (view) => formatCalendarList(view, followUpServerFlag(flags)))
  },
  'calendar get': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.calendar.get', {
      ...googleCallParams(flags),
      ref: getRequiredStringFlag(flags, 'ref'),
      ...calendarTarget(flags)
    })
    printResult(result, json, formatCalendarEvent)
  },
  'contacts find': async ({ flags, client, json }) => {
    const result = await callGoogle(client, 'google.contacts.find', {
      ...googleCallParams(flags),
      query: getRequiredStringFlag(flags, 'query')
    })
    printResult(result, json, formatContacts)
  }
}

function gmailBodyFormatFlag(flags: HandlerContext['flags']): GmailBodyFormat {
  const value = getPresentStringFlag(flags, 'format') ?? 'plain'
  const format = GMAIL_BODY_FORMATS.find((entry) => entry === value)
  if (!format) {
    throw new RuntimeClientError('invalid_argument', '--format must be plain, html-text, or html')
  }
  return format
}
