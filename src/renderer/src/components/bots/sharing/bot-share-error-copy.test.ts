import { describe, expect, it } from 'vitest'
import { BOT_PACKAGE_NEWER_ERROR } from '../../../../../shared/bots/bot-package'
import { BOT_SHARE_ERRORS } from '../../../../../shared/bots/bot-share-errors'
import { botShareErrorMessage } from './bot-share-error-copy'

describe('botShareErrorMessage', () => {
  it('maps network, proxy, TLS, timeout, 429 and 5xx receive errors to the unreachable copy', () => {
    const expected = "Couldn't reach Orca Cloud. Check your connection and try again."
    const causes: unknown[] = [
      new Error(BOT_SHARE_ERRORS.unreachable),
      new Error('skill-download-transport-failed'),
      new Error('skill-cloud-request-timeout'),
      new Error('skill_rate_limit_exceeded'),
      new Error('skill_download_disabled'),
      new Error('skill_remote_install_disabled'),
      new Error('skill_package_request_failed'),
      new TypeError('fetch failed'),
      new Error('net::ERR_PROXY_CONNECTION_FAILED'),
      new Error('net::ERR_CERT_AUTHORITY_INVALID'),
      new Error('Proxy settings are invalid'),
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('certificate error'), {
          code: 'DEPTH_ZERO_SELF_SIGNED_CERT'
        })
      })
    ]
    for (const cause of causes) {
      expect(botShareErrorMessage(cause)).toBe(expected)
    }
  })

  it('maps newer schema packages to the update Orca copy', () => {
    expect(botShareErrorMessage(new Error(BOT_PACKAGE_NEWER_ERROR))).toBe(
      'Update Orca to open this shared bot.'
    )
  })

  it('maps damaged, unverifiable and expired package codes to the ask-for-new-link copy', () => {
    const expected =
      "This shared bot couldn't be opened. Ask the person who shared it for a new link."
    const codes = [
      'skill-download-size-mismatch',
      'skill-download-size-limit',
      'skill-download-archive-digest-mismatch',
      'skill-download-content-type-invalid',
      'skill-download-origin-rejected',
      'skill-download-url-rejected',
      'skill-download-grant-expired',
      'bot-package-invalid',
      'bot-package-digest-mismatch',
      'bot-package-identity-mismatch',
      'bot-package-transport-invalid',
      'bot-package-soul-invalid',
      'bot-package-undeclared-part',
      'skill-package-tar-truncated',
      'skill-package-file-digest-mismatch'
    ]
    for (const code of codes) {
      expect(botShareErrorMessage(new Error(code))).toBe(expected)
    }
  })

  it('keeps unknown errors generic and leaves existing share messages intact', () => {
    expect(botShareErrorMessage(new Error('unexpected failure'))).toBe(
      'Something went wrong. Try again.'
    )
    expect(botShareErrorMessage(new Error('skill-download-write-failed'))).toBe(
      'Something went wrong. Try again.'
    )
    expect(botShareErrorMessage(null)).toBe('Something went wrong. Try again.')
    expect(botShareErrorMessage(new Error(BOT_SHARE_ERRORS.unavailable))).toBe(
      "Orca Cloud doesn't accept bot shares yet."
    )
    expect(botShareErrorMessage(new Error(BOT_SHARE_ERRORS.stopped))).toBe(
      'This link was stopped. Publish to make a new link.'
    )
  })
})
