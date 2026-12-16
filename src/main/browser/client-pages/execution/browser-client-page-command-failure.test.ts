import { expect, it } from 'vitest'
import { browserClientPageCommandFailure } from './browser-client-page-command-failure'

it('forwards only known restore codes across the host boundary', () => {
  const signal = new AbortController().signal
  const code = 'browser_session_cookie_restore_unread:invalid_rows'
  expect(browserClientPageCommandFailure(new Error(code), signal)).toEqual({
    status: 'failed',
    errorCode: code
  })
  expect(browserClientPageCommandFailure(new Error(`${code}:private-path`), signal)).toEqual({
    status: 'failed',
    errorCode: 'browser_client_page_command_failed'
  })
})
