import { describe, expect, it } from 'vitest'
import type { ConnectorAccessRequest } from '../../../src/shared/connector-bot-access-contract'
import type { Translate } from '../i18n/mobile-i18n'
import { accessDecideFailureLine, phoneRequesterName } from './bot-access-request-copy'

const fill = (text: string, values?: object) =>
  text.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    values && name in values ? String((values as Record<string, unknown>)[name]) : match
  )
const translator =
  (table: Record<string, string>): Translate =>
  (key, fallback, options) =>
    fill(table[key] ?? fallback, options as object | undefined)
const english = translator({})
const keyOf: Translate = (key) => key
const portuguese = translator({
  'bots.people.guestSuffix': ' (convidado)',
  'bots.accessRequest.grantedNotAdded':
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

  it('names the bot’s computer when the phone knows it, and never says "this computer"', () => {
    expect(accessDecideFailureLine(request(), 'signed_out', english, 'm4 air')).toBe(
      'Sign in to Orca Cloud on m4 air to answer requests.'
    )
    const unnamed = accessDecideFailureLine(request(), 'signed_out', english, null)
    expect(unnamed).toBe('Sign in to Orca Cloud on the bot’s computer to answer requests.')
    expect(unnamed).not.toMatch(/this computer|your computer/)
    expect(unnamed).not.toContain('{{')
  })

  it('uses distinct keys, keeping full, expired and the generic line', () => {
    const keys = [
      'expired',
      'full',
      'granted_not_added',
      'signed_out',
      'signed_out',
      'cloud_error'
    ].map((error, i) => accessDecideFailureLine(request(), error, keyOf, i === 4 ? 'm4 air' : null))
    expect(keys).toEqual([
      'bots.accessDecide.expired',
      'bots.access.full',
      'bots.accessRequest.grantedNotAdded',
      'bots.accessRequest.signInToAnswerOnHost',
      'bots.accessRequest.signInToAnswer',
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
    expect(accessDecideFailureLine(request(), 'signed_out', english, null)).toBe(
      'Sign in to Orca Cloud on the bot’s computer to answer requests.'
    )
  })
})
