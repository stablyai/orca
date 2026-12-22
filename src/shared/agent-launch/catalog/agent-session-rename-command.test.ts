import { describe, expect, it } from 'vitest'
import { buildAgentSessionRename } from './agent-session-rename-command'

describe('buildAgentSessionRename', () => {
  it('sends a multi-line tab title as one line without control characters', () => {
    expect(
      buildAgentSessionRename('claude', '  Fix\tthe\r\nlogin\u0007 bug\u009b\u001b  ')
    ).toEqual({ name: 'Fix the login bug', text: '/rename Fix the login bug', delivery: 'paste' })
  })

  it('cuts a long name at 200 characters without splitting one', () => {
    const name = buildAgentSessionRename('pi', `${'a'.repeat(199)}😀😀`)?.name
    expect(name).toBe(`${'a'.repeat(199)}😀`)
  })

  it('leaves the session alone for a cleared or blank name', () => {
    expect(buildAgentSessionRename('claude', null)).toBeNull()
    expect(buildAgentSessionRename('claude', ' \n\u0007 ')).toBeNull()
  })

  it('refuses names the agent would misread rather than rewriting them', () => {
    expect(buildAgentSessionRename('copilot', 'say "hi"')).toBeNull()
    expect(buildAgentSessionRename('qwen-code', '-auto')).toBeNull()
    expect(buildAgentSessionRename('qwen-code', 'a-b')?.text).toBe('/rename a-b')
  })

  it('names no session for an agent without a rename command', () => {
    expect(buildAgentSessionRename('unknown', 'Fix login')).toBeNull()
  })
})
