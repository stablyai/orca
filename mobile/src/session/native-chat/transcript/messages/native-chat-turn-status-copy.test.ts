import { describe, expect, it } from 'vitest'
import { translate } from '../../../../i18n/mobile-i18n'
import { formatMobileNativeChatActiveTurnLabel } from './native-chat-turn-status-copy'

describe('mobile native-chat retry status copy', () => {
  it('formats all retry families with duration, attempts, and HTTP status interpolation', () => {
    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'rate_limited', attempt: 1, maxAttempts: 5 }
        },
        translate,
        12
      )
    ).toBe('Rate limited · retrying in 12s (1/5)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'server_busy', attempt: 2, maxAttempts: 5 }
        },
        translate,
        15
      )
    ).toBe('Server busy · retrying in 15s (2/5)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'connection_error', attempt: 1, maxAttempts: 4 }
        },
        translate,
        8
      )
    ).toBe('Connection problem · retrying in 8s (1/4)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'connection_error' }
        },
        translate,
        8
      )
    ).toBe('Connection problem · retrying in 8s')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'connection_error', attempt: 1, maxAttempts: 4 }
        },
        translate,
        0
      )
    ).toBe('Connection problem · retrying (1/4)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'connection_error' }
        },
        translate,
        0
      )
    ).toBe('Connection problem · retrying')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'server_error', httpStatus: 502, attempt: 2, maxAttempts: 5 }
        },
        translate,
        9
      )
    ).toBe('Temporary error · retrying in 9s (HTTP 502, 2/5)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'server_error', httpStatus: 504 }
        },
        translate,
        9
      )
    ).toBe('Temporary error · retrying in 9s (HTTP 504)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'server_error', httpStatus: 500, attempt: 3, maxAttempts: 5 }
        },
        translate,
        0
      )
    ).toBe('Temporary error · retrying (HTTP 500, 3/5)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'server_error', httpStatus: 408 }
        },
        translate,
        0
      )
    ).toBe('Temporary error · retrying (HTTP 408)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'server_error', attempt: 2, maxAttempts: 5 }
        },
        translate,
        6
      )
    ).toBe('Temporary error · retrying in 6s (2/5)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'server_error' }
        },
        translate,
        6
      )
    ).toBe('Temporary error · retrying in 6s')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'server_error', attempt: 2, maxAttempts: 5 }
        },
        translate,
        0
      )
    ).toBe('Temporary error · retrying (2/5)')

    expect(
      formatMobileNativeChatActiveTurnLabel(
        {
          thinking: false,
          stopping: false,
          retry: { kind: 'server_error' }
        },
        translate,
        0
      )
    ).toBe('Temporary error · retrying')
  })
})
