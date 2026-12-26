import { describe, expect, it } from 'vitest'
import { extractLoginShellAgentHome } from './agent-home-login-shell'

describe('extractLoginShellAgentHome', () => {
  it('extracts and normalizes the framed home path after login-profile stdout noise', () => {
    const stdout = [
      'Welcome to devbox',
      '/opt/homebrew/bin',
      '\0__ORCA_AGENT_HOME__=/srv/custom/grok///',
      '\0__ORCA_AGENT_HOME_END__',
      ''
    ].join('\n')

    expect(extractLoginShellAgentHome(stdout)).toBe('/srv/custom/grok')
  })

  it('preserves start marker text embedded inside a valid single-line path', () => {
    const stdout = [
      'Welcome to devbox',
      '\0__ORCA_AGENT_HOME__=/srv/__ORCA_AGENT_HOME__=/other',
      '\0__ORCA_AGENT_HOME_END__',
      ''
    ].join('\n')

    expect(extractLoginShellAgentHome(stdout)).toBe('/srv/__ORCA_AGENT_HOME__=/other')
  })

  it('returns null when the variable is unset even if profile stdout contains a path', () => {
    const stdout = '/opt/homebrew/bin\n\0__ORCA_AGENT_HOME__=\0__ORCA_AGENT_HOME_END__\n'

    expect(extractLoginShellAgentHome(stdout)).toBeNull()
  })

  it('handles CRLF and rejects embedded newlines, markers, trailing CR, or truncated output', () => {
    expect(
      extractLoginShellAgentHome(
        'banner\r\n\0__ORCA_AGENT_HOME__=/srv/kiro\r\n\0__ORCA_AGENT_HOME_END__\r\n'
      )
    ).toBe('/srv/kiro')

    expect(
      extractLoginShellAgentHome(
        '\0__ORCA_AGENT_HOME__=/srv/grok\n/other\n\0__ORCA_AGENT_HOME_END__\n'
      )
    ).toBeNull()

    expect(
      extractLoginShellAgentHome(
        '\0__ORCA_AGENT_HOME__=/srv/grok\n__ORCA_AGENT_HOME__=/other\n\0__ORCA_AGENT_HOME_END__\n'
      )
    ).toBeNull()

    expect(
      extractLoginShellAgentHome(
        '\0__ORCA_AGENT_HOME__=/srv/grok\n__ORCA_AGENT_HOME_END__\n/other\n\0__ORCA_AGENT_HOME_END__\n'
      )
    ).toBeNull()

    expect(
      extractLoginShellAgentHome('\0__ORCA_AGENT_HOME__=/srv/grok\r\n\0__ORCA_AGENT_HOME_END__\n')
    ).toBeNull()

    expect(
      extractLoginShellAgentHome(
        `\0__ORCA_AGENT_HOME__=/${'a'.repeat(4095)}\r\0__ORCA_AGENT_HOME_END__\n`
      )
    ).toBeNull()

    expect(
      extractLoginShellAgentHome(
        `\0__ORCA_AGENT_HOME__=/${'a'.repeat(4095)}\r\0__ORCA_AGENT_HOME_END__\r\n`
      )
    ).toBeNull()

    expect(
      extractLoginShellAgentHome(
        `\0__ORCA_AGENT_HOME__=/${'a'.repeat(4096)}\0__ORCA_AGENT_HOME_END__\n`
      )
    ).toBeNull()

    expect(
      extractLoginShellAgentHome(
        `\0__ORCA_AGENT_HOME__=/${'a'.repeat(4095)}\n\0__ORCA_AGENT_HOME_END__\n`
      )
    ).toBe(`/${'a'.repeat(4095)}`)

    expect(extractLoginShellAgentHome('\0__ORCA_AGENT_HOME__=/srv/grok\n')).toBeNull()
  })
})
