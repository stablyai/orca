import { expect, it } from 'vitest'
import { redactedBotToolDetail } from './bot-tool-redaction'

it('does not corrupt an @ in a tool URL query while still hiding userinfo', () => {
  const queryUrl = 'https://api.example.com?email=alice@example.com'
  const credentialUrl = 'https://alice:hunter2@api.example.com/catalog?email=alice@example.com'
  expect(redactedBotToolDetail({ name: 'catalog', url: queryUrl, transport: 'http' })).toBe(queryUrl)
  expect(
    redactedBotToolDetail({ name: 'catalog', url: credentialUrl, transport: 'http' })
  ).toBe('https://[redacted]@api.example.com/catalog?email=alice@example.com')
})
