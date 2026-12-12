import { describe, expect, it, vi } from 'vitest'

vi.mock('../credentials/encrypted-api-key-file-store', () => ({
  createEncryptedApiKeyFileStore: () => ({})
}))
vi.mock('../credentials/saved-credential-readability', () => ({
  savedCredentialUnreadable: async () => undefined
}))

import { parseSonioxSpeechCredential } from './soniox-api-key-store'

describe('parseSonioxSpeechCredential', () => {
  it('reads the key and region saved together', () => {
    expect(parseSonioxSpeechCredential('{"apiKey":"abc","region":"eu"}')).toEqual({
      apiKey: 'abc',
      region: 'eu'
    })
  })

  it('treats a key saved before regions as a key for the global endpoint', () => {
    expect(parseSonioxSpeechCredential('abc')).toEqual({ apiKey: 'abc', region: 'us' })
  })

  it('falls back to the global endpoint for an unknown region', () => {
    expect(parseSonioxSpeechCredential('{"apiKey":"abc","region":"mars"}')).toEqual({
      apiKey: 'abc',
      region: 'us'
    })
  })
})
