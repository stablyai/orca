import { describe, expect, it } from 'vitest'
import { SendParams } from './send-params'

// A subject is required on every send; blank values must fail like empty ones so no
// message is stored and delivered without readable content.

function parseSubject(subject: unknown, body?: string) {
  return SendParams.safeParse({
    to: 'run:test-run',
    subject,
    from: 'term_test',
    ...(body === undefined ? {} : { body })
  })
}

describe('SendParams.subject', () => {
  it('rejects an empty subject', () => {
    const result = parseSubject('')
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('Missing --subject')
    }
  })

  it.each(['   ', '\t', '\n', ' \t\n '])('rejects a whitespace-only subject %j', (subject) => {
    const result = parseSubject(subject)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('Missing --subject')
    }
  })

  it('rejects a whitespace-only subject even with a body', () => {
    const result = parseSubject('   ', 'details')
    expect(result.success).toBe(false)
  })

  it('accepts a non-blank subject without a body', () => {
    const result = parseSubject('ready')
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.subject).toBe('ready')
    }
  })

  it('preserves interior whitespace in a valid subject', () => {
    const result = parseSubject(' weekly report ')
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.subject).toBe(' weekly report ')
    }
  })
})
