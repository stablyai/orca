import { describe, expect, it } from 'vitest'
import { matchingCodexMcpCallback } from './codex-mcp-sign-in-callback'

const REDIRECT = 'http://127.0.0.1:41234/callback'
const QUERY = '?code=made-up-code&state=made-up-state'

describe('a pasted Codex MCP callback', () => {
  it('is taken without http://', () => {
    expect(matchingCodexMcpCallback(`127.0.0.1:41234/callback${QUERY}`, REDIRECT)?.href).toBe(
      `${REDIRECT}${QUERY}`
    )
  })

  it.each([
    `127.0.0.1:41235/callback${QUERY}`,
    `127.0.0.1:41234/other${QUERY}`,
    `127.0.0.1:41234@evil.example/callback${QUERY}`
  ])('refuses %j', (pasted) => {
    expect(matchingCodexMcpCallback(pasted, REDIRECT)).toBeNull()
  })

  it('never reads a non-loopback host as this computer', () => {
    expect(
      matchingCodexMcpCallback(`evil.example/callback${QUERY}`, 'http://evil.example/callback')
    ).toBeNull()
  })
})
