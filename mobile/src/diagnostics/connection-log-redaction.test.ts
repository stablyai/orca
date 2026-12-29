import { describe, expect, it } from 'vitest'
import type { ConnectionLogEntry } from './connection/connection-log-types'
import { redactConnectionLogEntry, redactConnectionLogText } from './connection-log-redaction'

const SAMPLE_SECRET_KEY = ['priv', 'key', 'b64', 'sample', 'value'].join('_')
const SAMPLE_ACCESS_TOKEN = ['acc', 'tok', 'sample', 'value'].join('_')
const SAMPLE_REFRESH_TOKEN = ['ref', 'tok', 'sample', 'value'].join('_')
const SAMPLE_PUBLIC_KEY = ['pub', 'key', 'b64', 'sample', 'value'].join('_')

describe('redactConnectionLogText', () => {
  it('redacts secretKeyB64 alongside publicKeyB64 in JSON and key-value payloads', () => {
    const jsonPayload = JSON.stringify({
      publicKeyB64: SAMPLE_PUBLIC_KEY,
      secretKeyB64: SAMPLE_SECRET_KEY
    })
    expect(redactConnectionLogText(jsonPayload)).toBe(
      '{"publicKeyB64":"[redacted]","secretKeyB64":"[redacted]"}'
    )
    expect(redactConnectionLogText(`secretKeyB64=${SAMPLE_SECRET_KEY}`)).toBe(
      'secretKeyB64=[redacted]'
    )
    expect(redactConnectionLogText(`secretKeyB64="${SAMPLE_SECRET_KEY}"`)).toBe(
      'secretKeyB64="[redacted]"'
    )
    expect(redactConnectionLogText(`"secretKeyB64": "${SAMPLE_SECRET_KEY}`)).toBe(
      '"secretKeyB64": "[redacted]'
    )
  })

  it('redacts accessToken and refreshToken in JSON, key-value, and URL query strings', () => {
    const jsonPayload = JSON.stringify({
      accessToken: `Bearer ${SAMPLE_ACCESS_TOKEN}`,
      refreshToken: SAMPLE_REFRESH_TOKEN
    })
    expect(redactConnectionLogText(jsonPayload)).toBe(
      '{"accessToken":"[redacted]","refreshToken":"[redacted]"}'
    )
    const kvPayload = `accessToken=${SAMPLE_ACCESS_TOKEN}; refreshToken='${SAMPLE_REFRESH_TOKEN}'`
    expect(redactConnectionLogText(kvPayload)).toBe(
      "accessToken=[redacted]; refreshToken='[redacted]'"
    )
    const accessUrl = `https://relay.example/auth?accessToken=${SAMPLE_ACCESS_TOKEN}`
    expect(redactConnectionLogText(accessUrl)).toBe(
      'https://relay.example/auth?accessToken=[redacted]'
    )
    const refreshUrl = `https://relay.example/auth?refreshToken=${SAMPLE_REFRESH_TOKEN}`
    expect(redactConnectionLogText(refreshUrl)).toBe(
      'https://relay.example/auth?refreshToken=[redacted]'
    )
  })

  it('preserves existing token, userinfo redaction, and safe text', () => {
    const wsUrl = 'wss://user:pass@host.example/ws?resumeToken=abc123'
    expect(redactConnectionLogText(wsUrl)).toBe(
      'wss://[redacted]@host.example/ws?resumeToken=[redacted]'
    )
    expect(redactConnectionLogText('Connected to relay over LAN')).toBe(
      'Connected to relay over LAN'
    )
  })
})

describe('redactConnectionLogEntry', () => {
  it('redacts secretKeyB64, accessToken, and refreshToken in both message and detail', () => {
    const entry: ConnectionLogEntry = {
      id: '1',
      ts: Date.parse('2026-01-01T12:00:00Z'),
      level: 'error',
      message: `auth failed accessToken=${SAMPLE_ACCESS_TOKEN}`,
      detail: `{"secretKeyB64":"${SAMPLE_SECRET_KEY}","refreshToken":"${SAMPLE_REFRESH_TOKEN}"}`
    }
    expect(redactConnectionLogEntry(entry)).toEqual({
      ...entry,
      message: 'auth failed accessToken=[redacted]',
      detail: '{"secretKeyB64":"[redacted]","refreshToken":"[redacted]"}'
    })
  })
})
