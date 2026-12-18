import { describe, expect, it } from 'vitest'
import { authorizableScope, registrationCovers, withRegisteredScope } from './bot-tool-oauth-scope'

const client = (scope?: string) => ({
  client_id: 'orca-client',
  ...(scope === undefined ? {} : { scope })
})

describe('registrationCovers', () => {
  it('reuses a registration that holds every wanted scope, in any order or spacing', () => {
    expect(registrationCovers(client('offline_access  read'), 'read offline_access')).toBe(true)
    expect(registrationCovers(client('read write offline_access'), 'read')).toBe(true)
  })

  it('refuses a registration missing a wanted scope', () => {
    expect(registrationCovers(client('read'), 'read offline_access')).toBe(false)
    expect(registrationCovers(client(''), 'read')).toBe(false)
  })

  it('reuses a registration that names no scope, or when no scope is wanted', () => {
    expect(registrationCovers(client(), 'read offline_access')).toBe(true)
    expect(registrationCovers(client('read'), undefined)).toBe(true)
  })
})

describe('withRegisteredScope', () => {
  it('records the scope sent when the answer leaves it out', () => {
    expect(withRegisteredScope(client(), 'read offline_access')).toEqual(
      client('read offline_access')
    )
  })

  it('keeps the scope the server registered', () => {
    const narrowed = client('read')
    expect(withRegisteredScope(narrowed, 'read offline_access')).toBe(narrowed)
  })

  it('records nothing when no scope was sent', () => {
    const plain = client()
    expect(withRegisteredScope(plain, undefined)).toBe(plain)
  })
})

describe('authorizableScope', () => {
  it('asks only for the wanted scopes the registration holds, in wanted order', () => {
    expect(authorizableScope(client('offline_access read'), 'read offline_access')).toBe(
      'read offline_access'
    )
    expect(authorizableScope(client('read'), 'read offline_access')).toBe('read')
  })

  it('asks for no scope when the registration holds none of them', () => {
    expect(authorizableScope(client('write'), 'read')).toBeUndefined()
  })

  it('asks for the wanted scope when the registration names none', () => {
    expect(authorizableScope(client(), 'read offline_access')).toBe('read offline_access')
    expect(authorizableScope(client('read'), undefined)).toBeUndefined()
  })
})
