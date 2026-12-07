import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getGrokAccountStatus } from './status'

let grokHome: string
const originalGrokHome = process.env.GROK_HOME
const NOW = Date.UTC(2026, 11, 1, 12)
const expiry = (offsetMs: number): string => new Date(NOW + offsetMs).toISOString()

function writeAuth(entries: Record<string, unknown>): void {
  writeFileSync(join(grokHome, 'auth.json'), JSON.stringify(entries))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  grokHome = mkdtempSync(join(tmpdir(), 'orca-grok-status-'))
  process.env.GROK_HOME = grokHome
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(grokHome, { recursive: true, force: true })
  if (originalGrokHome === undefined) {
    delete process.env.GROK_HOME
  } else {
    process.env.GROK_HOME = originalGrokHome
  }
})

describe('getGrokAccountStatus', () => {
  it('marks Grok Build 2.0 Cursor-issued sessions as usageSupported: false', () => {
    writeAuth({
      'cursor::session': {
        key: 'cursor-token',
        email: 'user@example.test',
        expires_at: expiry(-60_000)
      }
    })

    expect(getGrokAccountStatus()).toEqual({
      signedIn: true,
      email: 'user@example.test',
      teamId: null,
      tokenFresh: false,
      usageSupported: false,
      error: null
    })
  })

  it('marks standard xAI sessions as usageSupported: true', () => {
    writeAuth({
      'https://auth.x.ai::client': {
        key: 'xai-token',
        email: 'user@example.test',
        expires_at: expiry(86_400_000)
      }
    })

    expect(getGrokAccountStatus()).toEqual({
      signedIn: true,
      email: 'user@example.test',
      teamId: null,
      tokenFresh: true,
      usageSupported: true,
      error: null
    })
  })
})
