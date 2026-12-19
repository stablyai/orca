import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  UPDATER_FAILURE_COPY,
  updaterCodedMessage,
  type UpdaterFailureCode
} from '../../../../shared/updater/updater-failure-copy'
import { updaterMessageText } from './updater-message-copy'

// Why a holder: vi.mock is hoisted above this module's imports, so the catalog loads after them.
const zhHant = vi.hoisted((): Record<string, string> => ({}))

vi.mock('@/i18n/i18n', () => ({
  translate: (key: string, fallback: string, options?: Record<string, string>) =>
    (zhHant[key.replace('updates.failure.', '')] ?? fallback).replace(
      /\{\{(\w+)\}\}/g,
      (_, name: string) => options?.[name] ?? ''
    )
}))

Object.assign(
  zhHant,
  JSON.parse(readFileSync(new URL('../../i18n/locales/zh-Hant.json', import.meta.url), 'utf8'))
    .updates.failure
)

// The English hosts sent before these sentences had codes; older clients still show it.
const SENT_ENGLISH: [UpdaterFailureCode, string][] = [
  [
    'restartToInstallFailedMac',
    'Could not restart to install the update. Quit and reopen Quibo, then try again.'
  ],
  ['installerStartFailed', 'Could not start the update installer. Quibo remains open.'],
  [
    'runningInstancesCheckFailed',
    'Could not check for other running Quibo instances. Quibo remains open. Try again. If the check keeps failing, close the other Quibo instances and background orca serve servers, then quit Quibo to let the update install on exit. Reopen Quibo afterwards.'
  ],
  [
    'serveRestartPrepareFailed',
    'Could not prepare the supervised server restart. Quibo remains running.'
  ],
  [
    'serveNotSupervised',
    'This orca serve process was not started by an update-capable supervisor. Keep it running and update Quibo through its service manager.'
  ],
  [
    'serveUpdateIncomplete',
    'The server update did not complete: Could not invoke the native updater.'
  ]
]

const REASON = { reason: 'Could not invoke the native updater.' }

describe('updater install and serve failure codes', () => {
  it.each(SENT_ENGLISH)('%s keeps the English hosts sent', (code, english) => {
    const coded = updaterCodedMessage(code, REASON)
    expect(coded.message).toBe(english)
    expect(coded.messageCode).toBe(code)
  })

  it.each(SENT_ENGLISH.map(([code]) => code))('translates %s on the desktop', (code) => {
    const coded = updaterCodedMessage(code, REASON)
    const text = updaterMessageText(coded)
    expect(text).toBe(zhHant[code]?.replace('{{reason}}', REASON.reason))
    expect(text).not.toBe(coded.message)
  })

  it('keeps the host English for an older host, an unknown code, or a missing reason', () => {
    const message = UPDATER_FAILURE_COPY.installerStartFailed
    expect(updaterMessageText({ message })).toBe(message)
    expect(updaterMessageText({ message, messageCode: 'newerHostCode' })).toBe(message)
    expect(
      updaterMessageText({
        message: 'The server update did not complete: x',
        messageCode: 'serveUpdateIncomplete'
      })
    ).toBe('The server update did not complete: x')
  })
})
