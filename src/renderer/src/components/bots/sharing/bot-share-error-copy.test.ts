import { describe, expect, it } from 'vitest'
import { BOT_PACKAGE_NEWER_ERROR } from '../../../../../shared/bots/sharing/bot-package'
import { BOT_SHARE_ERRORS } from '../../../../../shared/bots/sharing/bot-share-errors'
import { botShareErrorCode, botShareErrorMessage } from './bot-share-error-copy'

describe('botShareErrorMessage', () => {
  it('maps the three receive share error codes to their approved copy', () => {
    expect(botShareErrorMessage(new Error(BOT_SHARE_ERRORS.unreachable))).toBe(
      "Couldn't reach Orca Cloud. Check your connection and try again."
    )
    expect(botShareErrorMessage(new Error(BOT_PACKAGE_NEWER_ERROR))).toBe(
      'Update Orca to open this shared bot.'
    )
    expect(botShareErrorMessage(new Error(BOT_SHARE_ERRORS.packageInvalid))).toBe(
      "This shared bot couldn't be opened. Ask the person who shared it for a new link."
    )
  })

  it('keeps sharer-side and unknown errors on their existing behavior', () => {
    // Sharer-side prepare/publish failures (e.g. a 5 MB memory note or network error) must not show receive copy.
    for (const cause of [
      new Error('skill-package-file-size-limit'),
      new Error('bot-package-path-not-allowed'),
      new TypeError('fetch failed'),
      new Error('net::ERR_PROXY_CONNECTION_FAILED'),
      new Error('unexpected failure'),
      null
    ]) {
      expect(botShareErrorCode(cause)).toBeNull()
      expect(botShareErrorMessage(cause)).toBe('Something went wrong. Try again.')
    }
    expect(botShareErrorMessage(new Error(BOT_SHARE_ERRORS.unavailable))).toBe(
      "Orca Cloud doesn't accept bot shares yet."
    )
    expect(botShareErrorMessage(new Error(BOT_SHARE_ERRORS.stopped))).toBe(
      'This link was stopped. Publish to make a new link.'
    )
  })
})
