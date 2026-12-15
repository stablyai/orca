import { describe, expect, it } from 'vitest'
import {
  isAuthError,
  isGssapiOnlyPermissionDenied,
  isTransientReconnectError
} from './ssh-reconnect-error-classification'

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
  ])('rejects a 256KB server banner of %s', (_shape, message) => {
    expect(isGssapiOnlyPermissionDenied(new Error(message))).toBe(false)
  })
})

describe('isAuthError', () => {
  it.each([
    ['Permission denied, please try again.', true],
    ['alice@host: Permission denied (publickey,password).', true],
    ['banner: Permission denied (custom) then Permission denied (gssapi-with-mic).', true],
    ['Permission denied (publickey', false],
    ['Permission denied (custom)', false],
    ['EACCES: permission denied, open /tmp/file', false]
  ])('classifies %j as %s', (message, expected) => {
    expect(isAuthError(new Error(message))).toBe(expected)
  })

  it.each([
    ['repeated unterminated prefix', 'permission denied (x'.repeat(8000), false],
    [
      'repeated prefix closed without auth method',
      `${'permission denied (x'.repeat(8000)})`,
      false
    ],
    [
      'repeated prefix followed by a real auth method',
      `${'permission denied (x'.repeat(8000)}gssapi-with-mic)`,
      true
    ]
  ])('classifies pathological server stderr with %s as %s', (_shape, message, expected) => {
    expect(isAuthError(new Error(message))).toBe(expected)
  })

  it('preserves transient reconnect classification when probe stderr contains repeated permission denied prefixes', () => {
    const err = new Error(`${'permission denied (x'.repeat(8000)}\nConnection timed out`)
    expect(isAuthError(err)).toBe(false)
    expect(isTransientReconnectError(err)).toBe(true)
  })
})
