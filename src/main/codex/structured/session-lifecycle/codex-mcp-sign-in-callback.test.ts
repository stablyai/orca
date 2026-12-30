import { describe, expect, it } from 'vitest'
import { matchingCodexMcpCallback } from './codex-mcp-sign-in-callback'

const REDIRECT = 'http://127.0.0.1:41234/callback'
const QUERY = '?code=made-up-code&state=made-up-state'

describe('a pasted Codex MCP callback', () => {
  it.each([
    [`${REDIRECT}${QUERY}`, REDIRECT],
    [` 127.0.0.1:41234/callback${QUERY} `, REDIRECT],
    [`localhost:41234/callback${QUERY}`, 'http://localhost:41234/callback']
  ])('takes %j', (pasted, redirectUri) => {
    expect(matchingCodexMcpCallback(pasted, redirectUri)?.search).toBe(QUERY)
  })

  it.each([
    `evil.example:41234/callback${QUERY}`,
    `127.0.0.1:41235/callback${QUERY}`,
    `127.0.0.1:41234/other${QUERY}`,
    `user@127.0.0.1:41234/callback${QUERY}`,
    '127.0.0.1:41234:text',
    `127.0.0.1:41234@evil.example/callback${QUERY}`,
    `//127.0.0.1:41234/callback${QUERY}`,
    `ftp://127.0.0.1:41234/callback${QUERY}`
  ])('refuses %j', (pasted) => {
    expect(matchingCodexMcpCallback(pasted, REDIRECT)).toBeNull()
  })

  it('never reads a non-loopback host as this computer', () => {
    expect(
      matchingCodexMcpCallback(`evil.example/callback${QUERY}`, 'http://evil.example/callback')
    ).toBeNull()
  })
})
