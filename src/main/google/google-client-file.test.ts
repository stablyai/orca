import { describe, expect, it } from 'vitest'
import { parseGoogleClientFile } from './google-client-file'

function refusal(installed: Record<string, unknown>): string {
  const parsed = parseGoogleClientFile(
    JSON.stringify({
      installed: { client_id: '123-abc.apps.googleusercontent.com', ...installed }
    })
  )
  if (parsed.ok) {
    throw new Error('expected the file to be refused')
  }
  return parsed.message
}

describe('parseGoogleClientFile', () => {
  it('refuses a missing or blank secret differently from a damaged file', () => {
    const noSecret = [{}, { client_secret: '' }, { client_secret: '   ' }].map(refusal)
    const damaged = [
      { client_id: 'not-a-client', client_secret: 'GOCSPX-secret' },
      { client_secret: 12345 }
    ].map(refusal)

    expect(new Set(noSecret).size).toBe(1)
    expect(new Set(damaged).size).toBe(1)
    expect(noSecret[0]).not.toBe(damaged[0])
  })
})
