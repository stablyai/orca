import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { isClaudeLocalSignInLink } from './claude-sign-in-browser'
const roots: string[] = []
const originalPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

describe('isClaudeLocalSignInLink', () => {
  const link = (base: string, redirect: string): string =>
    `${base}?redirect_uri=${encodeURIComponent(redirect)}&state=s`

  it('refuses the printed pasted-code link and anything not from Claude', () => {
    const authorize = 'https://claude.com/cai/oauth/authorize'
    expect(
      isClaudeLocalSignInLink(link(authorize, 'https://platform.claude.com/oauth/code/callback'))
    ).toBe(false)
    expect(isClaudeLocalSignInLink(link(authorize, 'http://attacker.test/callback'))).toBe(false)
    expect(
      isClaudeLocalSignInLink(
        link('https://claude.com.evil.test/oauth/authorize', 'http://localhost:1/callback')
      )
    ).toBe(false)
    expect(
      isClaudeLocalSignInLink(
        link('http://claude.com/cai/oauth/authorize', 'http://localhost:1/callback')
      )
    ).toBe(false)
    expect(isClaudeLocalSignInLink('not a url')).toBe(false)
  })
})
