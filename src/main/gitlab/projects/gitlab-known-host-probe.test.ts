import { describe, expect, it } from 'vitest'
import { parseGlabAuthStatusHosts } from './gitlab-known-host-probe'

describe('parseGlabAuthStatusHosts', () => {
  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n']
  ])('reads ported host headers from %s output', (_label, eol) => {
    const output = [
      'gitlab.com',
      '  ✓ Logged in to gitlab.com as alice (keyring)',
      'gitlab.internal:8443',
      '  x No token found',
      ''
    ].join(eol)

    expect(parseGlabAuthStatusHosts(output)).toEqual(['gitlab.com', 'gitlab.internal:8443'])
  })
})
