import { describe, expect, it } from 'vitest'
import { maskRequestHeaders } from './request-header-mask'

describe('maskRequestHeaders', () => {
  it('keeps every name and no part of a secret value', () => {
    const secrets: Record<string, string> = {
      Authorization: 'Bearer SECRET-a1',
      'proxy-authorization': 'Basic SECRET-b2',
      Cookie: 'sid=SECRET-c3',
      'X-Firebase-AppCheck': 'SECRET-d4',
      'X-Api-Key': 'SECRET-e5',
      'x-csrf-token': 'SECRET-f6',
      'X-Session-Id': 'SECRET-g7',
      'X-Client-Secret': 'SECRET-h8',
      'X-Unknown-Custom': 'SECRET-i9',
      Referer: 'https://example.test/?code=SECRET-j0'
    }
    const masked = maskRequestHeaders({ ...secrets, 'Content-Type': 'application/json' })

    expect(Object.keys(masked ?? {})).toEqual([...Object.keys(secrets), 'Content-Type'])
    expect(JSON.stringify(masked)).not.toContain('SECRET')
    expect(masked?.Authorization).toBe('[masked, 16 chars]')
    expect(masked?.['Content-Type']).toBe('application/json')
  })

  it('keeps a header named __proto__', () => {
    const masked = maskRequestHeaders(JSON.parse('{"__proto__":"SECRET","Accept":"a"}'))

    expect(Object.keys(masked ?? {})).toEqual(['__proto__', 'Accept'])
  })

  it('reports a value that is not a header map as not captured', () => {
    expect(maskRequestHeaders(undefined)).toBeUndefined()
    expect(maskRequestHeaders('Authorization: x')).toBeUndefined()
  })
})
