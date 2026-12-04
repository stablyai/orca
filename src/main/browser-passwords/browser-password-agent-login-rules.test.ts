import { describe, expect, it } from 'vitest'
import type { BrowserPasswordEntrySummary } from '../../shared/browser/passwords/browser-passwords-types'
import { BROWSER_PASSWORD_AGENT_LOGIN_STATUSES } from '../../shared/browser/passwords/browser-password-agent-login'
import {
  browserPasswordAgentResultForFill,
  browserPasswordAgentResultForVerdict,
  chooseBrowserPasswordAgentEntry,
  exactOriginBrowserPasswordEntries,
  toBrowserPasswordAgentLoginEntry
} from './browser-password-agent-login-rules'

function entry(id: string, origin: string, username: string): BrowserPasswordEntrySummary {
  return { id, origin, username, createdAt: 1, updatedAt: 2, lastUsedAt: null }
}

const ORIGIN = 'https://login.example.test'
const saved = [
  entry('a', ORIGIN, 'alice'),
  entry('b', 'https://example.test', 'alice'),
  entry('c', 'http://login.example.test', 'alice'),
  entry('d', 'https://login.example.test:8443', 'alice'),
  entry('e', 'https://other.example.test', 'bob')
]

describe('exactOriginBrowserPasswordEntries', () => {
  it('keeps only logins saved for exactly this scheme, host and port', () => {
    expect(exactOriginBrowserPasswordEntries(ORIGIN, saved).map((e) => e.id)).toEqual(['a'])
  })
})

describe('chooseBrowserPasswordAgentEntry', () => {
  const exact = [entry('a', ORIGIN, 'alice'), entry('b', ORIGIN, 'bob'), entry('c', ORIGIN, 'bob')]

  it('picks the one login for the origin', () => {
    expect(chooseBrowserPasswordAgentEntry(ORIGIN, exact.slice(0, 1), {})).toMatchObject({
      kind: 'one',
      entry: { id: 'a' }
    })
  })

  it('returns candidates when several fit', () => {
    const choice = chooseBrowserPasswordAgentEntry(ORIGIN, exact, {})
    expect(choice.kind).toBe('ambiguous')
    expect(chooseBrowserPasswordAgentEntry(ORIGIN, exact, { username: 'bob' })).toMatchObject({
      kind: 'ambiguous'
    })
  })

  it('narrows by username or entry id', () => {
    expect(chooseBrowserPasswordAgentEntry(ORIGIN, exact, { username: 'alice' })).toMatchObject({
      kind: 'one',
      entry: { id: 'a' }
    })
    expect(chooseBrowserPasswordAgentEntry(ORIGIN, exact, { entryId: 'c' })).toMatchObject({
      kind: 'one',
      entry: { id: 'c' }
    })
  })

  it('finds nothing for an id saved on another origin', () => {
    expect(chooseBrowserPasswordAgentEntry(ORIGIN, exact, { entryId: 'zzz' }).kind).toBe('none')
    expect(chooseBrowserPasswordAgentEntry(ORIGIN, [], {}).kind).toBe('none')
    expect(chooseBrowserPasswordAgentEntry(ORIGIN, exact, { username: 'carol' }).kind).toBe('none')
  })
})

describe('toBrowserPasswordAgentLoginEntry', () => {
  it('copies only id, origin, username and last use', () => {
    expect(Object.keys(toBrowserPasswordAgentLoginEntry(saved[0])).sort()).toEqual([
      'id',
      'lastUsedAt',
      'origin',
      'username'
    ])
  })
})

describe('status mapping', () => {
  it('maps each preload answer to a status', () => {
    const status = (
      outcome: Parameters<typeof browserPasswordAgentResultForFill>[0],
      submitted = false
    ) => browserPasswordAgentResultForFill(outcome, submitted, 'a')?.status ?? null
    expect(status(null)).toBe('timeout')
    expect(status('challenge')).toBe('needs_human')
    expect(status('username-mismatch')).toBe('needs_human')
    expect(status('no-form')).toBe('no_login_form')
    expect(status('field-gone')).toBe('no_login_form')
    expect(status('not-visible')).toBe('no_login_form')
    expect(status('not-editable')).toBe('no_login_form')
    expect(status('filled-username', true)).toBe('filled')
    expect(status('filled', false)).toBe('filled')
    // Filled and submitted: the tracker's verdict decides.
    expect(status('filled', true)).toBeNull()
  })

  it('maps each tracker verdict to a status', () => {
    expect(browserPasswordAgentResultForVerdict('succeeded', false, 'a').status).toBe('signed_in')
    expect(browserPasswordAgentResultForVerdict('failed', false, 'a').status).toBe('failed')
    // No answer while the form stayed up is not the site saying no.
    expect(browserPasswordAgentResultForVerdict('unconfirmed', false, 'a').status).toBe('timeout')
    expect(browserPasswordAgentResultForVerdict('abandoned', false, 'a').status).toBe('timeout')
    expect(browserPasswordAgentResultForVerdict('deadline', false, 'a').status).toBe('timeout')
    expect(browserPasswordAgentResultForVerdict('succeeded', true, 'a').status).toBe('needs_human')
    expect(browserPasswordAgentResultForVerdict('failed', true, 'a').status).toBe('needs_human')
  })

  it('uses only declared statuses', () => {
    const results = [
      ...(['filled', 'filled-username', 'no-form', 'challenge', null] as const).map((o) =>
        browserPasswordAgentResultForFill(o, false, 'a')
      ),
      ...(['succeeded', 'failed', 'unconfirmed', 'abandoned', 'deadline'] as const).map((v) =>
        browserPasswordAgentResultForVerdict(v, false, 'a')
      )
    ]
    for (const result of results) {
      expect(BROWSER_PASSWORD_AGENT_LOGIN_STATUSES).toContain(result?.status)
    }
  })
})
