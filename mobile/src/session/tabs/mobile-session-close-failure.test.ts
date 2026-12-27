import { expect, it } from 'vitest'
import {
  failedSessionTabCloseCode,
  mobileSessionTabCloseFailure
} from './mobile-session-close-failure'

it('reads the stable code from a plain runtime error message', () => {
  expect(
    failedSessionTabCloseCode({ code: 'runtime_error', message: 'session_tab_close_pinned' })
  ).toBe('session_tab_close_pinned')
  expect(failedSessionTabCloseCode({ code: 'runtime_unavailable', message: 'ignored' })).toBe(
    'runtime_unavailable'
  )
})

it('names a pinned refusal and keeps the existing toast for other close failures', () => {
  expect(
    mobileSessionTabCloseFailure(
      failedSessionTabCloseCode({ code: 'runtime_error', message: 'session_tab_close_pinned' })
    )
  ).toBe('pinned')
  expect(mobileSessionTabCloseFailure('session_tab_close_pinned')).toBe('pinned')
  expect(mobileSessionTabCloseFailure('runtime_unavailable')).toBe('desktop-not-ready')
  expect(mobileSessionTabCloseFailure('runtime_error')).toBe('generic')
  expect(mobileSessionTabCloseFailure(undefined)).toBe('generic')
})
