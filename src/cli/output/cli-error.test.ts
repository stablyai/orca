import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatCliError, reportCliError } from './cli-error'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

function hostRefusal(code: string, message = code): RuntimeRpcFailureError {
  return new RuntimeRpcFailureError({
    id: '1',
    ok: false,
    error: { code, message },
    _meta: { runtimeId: 'runtime-1' }
  })
}

describe('ended terminal refusals', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['an exited terminal', hostRefusal('terminal_exited'), 'The terminal has exited.'],
    [
      'a terminal refusing input',
      hostRefusal('terminal_not_writable'),
      'The terminal is not accepting input; its process may have exited.'
    ],
    [
      'a local client error',
      new RuntimeClientError('terminal_exited', 'terminal_exited'),
      'The terminal has exited.'
    ],
    [
      'recovery text after the code',
      hostRefusal('terminal_exited', 'terminal_exited (retry id r-1)'),
      'The terminal has exited. (retry id r-1)'
    ],
    [
      'a message the host already worded',
      hostRefusal('terminal_exited', 'Terminal closed by the user.'),
      'Terminal closed by the user.'
    ]
  ])('explains %s', (_label, error, expected) => {
    expect(formatCliError(error)).toBe(expected)
  })

  it('keeps the bare code in --json output', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    reportCliError(hostRefusal('terminal_exited'), true)
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      ok: false,
      error: { code: 'terminal_exited', message: 'terminal_exited' }
    })
  })
})
