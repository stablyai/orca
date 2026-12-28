import { expect, it } from 'vitest'
import { redactedBotToolDetail } from './bot-tool-redaction'

it('preserves an @ in a tool URL query while still hiding userinfo', () => {
  const queryUrl = 'https://api.example.com?email=alice@example.com'
  const credentialUrl = 'https://alice:hunter2@api.example.com/catalog?email=alice@example.com'
  expect(redactedBotToolDetail({ name: 'catalog', url: queryUrl, transport: 'http' })).toBe(queryUrl)
  expect(
    redactedBotToolDetail({ name: 'catalog', url: credentialUrl, transport: 'http' })
  ).toBe('https://[redacted]@api.example.com/catalog?email=alice@example.com')
})

it('redacts userinfo for any URL scheme in command arguments', () => {
  const queryUrl = 'https://api.example.com?email=alice@example.com'
  const detail = redactedBotToolDetail({
    name: 'sync',
    command: 'node',
    args: [queryUrl, 'postgres://alice:p@ss@db.internal:5432/app', 'ssh://git@example.com/repo']
  })
  expect(detail).toContain(queryUrl)
  expect(detail).toContain('postgres://[redacted]@db.internal:5432/app')
  expect(detail).toContain('ssh://[redacted]@example.com/repo')
})
