import { describe, expect, it } from 'vitest'
import { redactSecrets, scrubText } from './redaction'

// Assembled at runtime so no token-shaped literal sits in the repository.
const tail = 'Ab1'.repeat(20)
const SECRETS = [
  `sk-ant-${tail}`,
  `sk-proj-${tail}`,
  `ghp_${tail}`,
  `github_pat_${tail}`,
  `AKIA${'A1'.repeat(8)}`,
  `xoxb-${tail}`,
  `eyJ${tail}.${tail}.${tail}`
]

describe('factory MCP redaction', () => {
  it.each(SECRETS)('removes a token shape %#', (secret) => {
    expect(redactSecrets(`before ${secret} after`)).toBe('before [redacted] after')
  })

  it('removes credentials from URLs, headers, assignments and key blocks', () => {
    expect(redactSecrets('postgres://reader:hunter2@db.local/factory')).toBe(
      'postgres://[redacted]@db.local/factory'
    )
    expect(redactSecrets('Authorization: Bearer abc.def-123')).toBe(
      'Authorization: Bearer [redacted]'
    )
    expect(redactSecrets('PGPASSWORD=hunter2 psql')).toBe('PGPASSWORD=[redacted] psql')
    expect(redactSecrets('{"api_key": "hunter2"}')).toBe('{"api_key": "[redacted]"}')
    expect(redactSecrets('a -----BEGIN PRIVATE KEY-----\nMIIabc')).toBe('a [redacted]')
  })

  it('redacts before truncating, so a cut never exposes half a token', () => {
    const out = scrubText(`${'x'.repeat(10)} ghp_${tail}`, 30)
    expect(out).not.toContain('ghp_')
    expect(out.length).toBeLessThanOrEqual(30 + '…[truncated]'.length)
  })
})
