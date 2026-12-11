import { describe, expect, it } from 'vitest'
import { isGssapiOnlyPermissionDenied } from './ssh-reconnect-error-classification'

describe('isGssapiOnlyPermissionDenied', () => {
  it.each([
    ['alice@cn-dev.example.com: Permission denied (gssapi-keyex,gssapi-with-mic).\n', true],
    [
      'System SSH probe failed (exit 255). stderr: banner line\nPermission denied (gssapi-with-mic).',
      true
    ],
    [
      'System SSH probe failed (exit 255). stderr: If you see Permission denied (gssapi-with-mic). run kinit.\nalice@cn-dev.example.com: Permission denied (publickey,password).',
      false
    ],
    ['Permission denied (publickey,gssapi-with-mic).', false],
    [
      'System SSH probe failed (exit 255). stderr: If you see Permission denied (gssapi-with-mic). run kinit.',
      false
    ]
  ])('classifies %j as %s', (message, expected) => {
    expect(isGssapiOnlyPermissionDenied(new Error(message))).toBe(expected)
  })

  it.each([
    ['newlines', '\n'.repeat(256 * 1024)],
    ['colon separators', ': '.repeat(128 * 1024)],
    ['unterminated method lists', `${'x: permission denied ('.repeat(12 * 1024)})`]
  ])('scans a 256KB server banner of %s in linear time', (_shape, message) => {
    const startedAt = performance.now()
    expect(isGssapiOnlyPermissionDenied(new Error(message))).toBe(false)
    expect(performance.now() - startedAt).toBeLessThan(50)
  })
})
