import { describe, expect, it } from 'vitest'
import type { ConnectorAccessRequest } from '../../../src/shared/connector-bot-access-contract'
import type { Translate } from '../i18n/mobile-i18n'
import { accessDecideFailureLine, phoneRequesterName } from './bot-access-request-copy'

const fill = (text: string, values?: unknown): string => {
  const entries =
    typeof values === 'object' && values !== null ? new Map(Object.entries(values)) : null
  return text.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    entries?.has(name) ? String(entries.get(name)) : match
  )
}
const translator =
  (table: Record<string, string>): Translate =>
  (key, fallback, options) =>
    fill(table[key] ?? fallback, options)
const english = translator({})
const keyOf: Translate = (key) => key
const portuguese = translator({
  'bots.people.guestSuffix': ' (convidado)',
  'bots.accessDecide.grantedNotAdded':
    'Acesso dado, mas não foi possível adicionar {{person}} a “Quem pode pedir”.'
})

const request = (
  requester: Partial<ConnectorAccessRequest['requester']> = {}
): ConnectorAccessRequest => ({
  requestId: 'r1',
  botId: 'b1',
  source: 'slack',
  workspaceId: 'T1',
  workspaceName: 'Acme',
  requester: { id: 'U1', name: 'Dana', handle: 'dana', detail: '', ...requester },
  createdAt: 0,
  expiresAt: 1
})

describe('accessDecideFailureLine on the phone', () => {
  it('says a granted person was not added, with no promise or retry', () => {
    const line = accessDecideFailureLine(request(), 'granted_not_added', english)
    expect(line).toBe('Access given, but Dana wasn’t added to Who can ask.')
    expect(line).not.toMatch(/will add|yet|try again/i)
  })

  it('tells the responder to sign in on the bot’s computer, never "this" or "your" computer', () => {
    const line = accessDecideFailureLine(request(), 'signed_out', english)
    expect(line).toBe('Sign in to Orca Cloud on the bot’s computer to answer requests.')
    expect(line).not.toMatch(/this computer|your computer/)
    expect(line).not.toContain('{{')
  })

  it('uses distinct keys, keeping full, expired and the generic line', () => {
    const keys = ['expired', 'full', 'granted_not_added', 'signed_out', 'cloud_error'].map(
      (error) => accessDecideFailureLine(request(), error, keyOf)
    )
    // Each phone branch keeps its existing key.
    expect(keys).toEqual([
      'bots.accessDecide.expired',
      'bots.access.full',
      'bots.accessDecide.grantedNotAdded',
      'bots.accessDecide.signedOut',
      'bots.access.decideFailed'
    ])
  })

  it('words a guest requester’s label in the phone’s language', () => {
    const guest = request({ name: 'Dana (guest)', standing: 'guest', plainName: 'Dana' })
    expect(phoneRequesterName(portuguese, guest)).toBe('Dana (convidado)')
    expect(accessDecideFailureLine(guest, 'granted_not_added', portuguese)).toBe(
      'Acesso dado, mas não foi possível adicionar Dana (convidado) a “Quem pode pedir”.'
    )
    expect(phoneRequesterName(portuguese, request({ name: 'Dana (guest)' }))).toBe('Dana (guest)')
  })
})

describe('the final unnamed-host line (UX)', () => {
  it('reads as UX worded it, with no placeholder', () => {
    expect(accessDecideFailureLine(request(), 'signed_out', english)).toBe(
      'Sign in to Orca Cloud on the bot’s computer to answer requests.'
    )
  })
})
