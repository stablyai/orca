import { describe, expect, it } from 'vitest'
import type { ApiKeyEntry } from '../../../../../shared/api-keys/api-keys-types'
import { apiKeyDraftOf, apiKeyFieldsOf, withApiKeyMethod } from './api-key-draft'

const ask = { mode: 'ask' } as const

describe('the API key form draft', () => {
  it('starts a new key with GET, HEAD and POST and no daily limit', () => {
    const draft = apiKeyDraftOf(null)
    expect(draft).toMatchObject({
      methods: ['GET', 'HEAD', 'POST'],
      limited: false,
      dailyLimit: '100'
    })
    expect(apiKeyFieldsOf(draft, ask)).toMatchObject({
      allowedMethods: ['GET', 'HEAD', 'POST'],
      dailyLimit: null
    })
  })

  it('opens a saved key with its own methods and limit, and saves no limit as null', () => {
    const entry: ApiKeyEntry = {
      id: 'k1',
      name: 'KEY',
      service: 'Svc',
      allowedHosts: ['api.svc.test'],
      attach: { kind: 'header', header: 'X-Api-Key' },
      envAllowed: false,
      allowedMethods: ['GET', 'DELETE'],
      dailyLimit: null,
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      usage: null
    }
    const draft = apiKeyDraftOf(entry)
    expect(draft).toMatchObject({ methods: ['GET', 'DELETE'], limited: false })
    expect(apiKeyFieldsOf(draft, ask).dailyLimit).toBeNull()
  })

  it('sends a limit that is not a whole number as NaN, for main to refuse by name', () => {
    const draft = { ...apiKeyDraftOf(null), limited: true, dailyLimit: '1e3' }
    expect(apiKeyFieldsOf(draft, ask).dailyLimit).toBeNaN()
    expect(apiKeyFieldsOf({ ...draft, dailyLimit: ' 25 ' }, ask).dailyLimit).toBe(25)
  })

  it('keeps methods in the fixed order as they are turned on and off', () => {
    expect(withApiKeyMethod(['POST', 'GET'], 'DELETE', true)).toEqual(['GET', 'POST', 'DELETE'])
    expect(withApiKeyMethod(['GET', 'POST'], 'GET', false)).toEqual(['POST'])
  })
})
