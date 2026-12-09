import { describe, expect, it } from 'vitest'
import type { ConnectorAccessRequest } from '../../../shared/connector-bot-access-contract'
import { accessDecideFailureMessage } from './bot-access-decide-failure'

const request: ConnectorAccessRequest = {
  requestId: 'r1',
  botId: 'b1',
  source: 'slack',
  workspaceId: 'T1',
  workspaceName: 'Acme',
  requester: { id: 'U1', name: 'Dana', handle: 'dana', detail: 'Dana Li' },
  createdAt: 0,
  expiresAt: 1
}

// English fallbacks with values filled, as translate() does with no catalog loaded.
const english = (_key: string, fallback: string, values?: Record<string, string | number>) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    values && name in values ? String(values[name]) : match
  )
const keyOf = (_key: string) => _key

describe('accessDecideFailureMessage', () => {
  it('says nothing for an expired request, which is closed anyway', () => {
    expect(accessDecideFailureMessage(request, 'expired', null, english)).toBeNull()
  })

  it('keeps the full-list sentence, naming the requester', () => {
    expect(accessDecideFailureMessage(request, 'full', null, english)).toBe(
      'Remove someone before adding Dana.'
    )
  })

  it('says a granted person was not added, with no retry and no promise', () => {
    const message = accessDecideFailureMessage(request, 'granted_not_added', 'm4 air', english)
    expect(message).toBe('Access given, but Dana wasn’t added to Who can ask.')
    expect(message).not.toMatch(/try again|will add|yet/i)
  })

  it('names a paired host’s computer when its name is known', () => {
    expect(accessDecideFailureMessage(request, 'signed_out', 'm4 air', english)).toBe(
      'Sign in to Orca Cloud on m4 air to answer requests.'
    )
  })

  it('says this computer, with no placeholder, for a local or unnamed place', () => {
    expect(accessDecideFailureMessage(request, 'signed_out', null, english)).toBe(
      'Sign in to Orca Cloud on this computer to answer requests.'
    )
    expect(accessDecideFailureMessage(request, 'signed_out', null, keyOf)).toBe(
      'bots.accessRequest.signInToAnswerHere'
    )
    expect(accessDecideFailureMessage(request, 'signed_out', 'm4 air', keyOf)).toBe(
      'bots.accessRequest.signInToAnswer'
    )
  })

  it.each(['not_this_host', 'cloud_unreachable', 'cloud_error', 'grant_expired', 'something_new'])(
    'keeps the generic message for %s',
    (error) => {
      expect(accessDecideFailureMessage(request, error, null, english)).toBe(
        'Couldn’t save your answer. Try again.'
      )
    }
  )

  it('uses a distinct key for each result', () => {
    const keys = ['full', 'granted_not_added', 'signed_out', 'cloud_unreachable'].map((error) =>
      accessDecideFailureMessage(request, error, null, keyOf)
    )
    expect(keys).toEqual([
      'bots.accessRequest.full',
      'bots.accessRequest.grantedNotAdded',
      'bots.accessRequest.signInToAnswerHere',
      'bots.accessRequest.decideFailed'
    ])
  })
})

describe('accessDecideFailureMessage names a guest in the reader’s language', () => {
  const guest: ConnectorAccessRequest = {
    ...request,
    requester: { ...request.requester, name: 'Dana (guest)', standing: 'guest', plainName: 'Dana' }
  }
  const german = (key: string, fallback: string, values?: Record<string, string | number>) =>
    english(key, key === 'bots.people.guestSuffix' ? ' (Gast)' : fallback, values)

  it('words the label in full and granted-not-added lines', () => {
    expect(accessDecideFailureMessage(guest, 'full', null, german)).toBe(
      'Remove someone before adding Dana (Gast).'
    )
    expect(accessDecideFailureMessage(guest, 'granted_not_added', null, german)).toBe(
      'Access given, but Dana (Gast) wasn’t added to Who can ask.'
    )
  })

  it('shows an older cloud’s labelled name as it came', () => {
    const older = { ...guest, requester: { ...guest.requester, standing: undefined } }
    expect(accessDecideFailureMessage(older, 'full', null, german)).toBe(
      'Remove someone before adding Dana (guest).'
    )
  })
})
