import { describe, expect, it } from 'vitest'
import { extractLoginShellAgentHome } from './agent-home-login-shell'

describe('extractLoginShellAgentHome', () => {
  it('extracts and normalizes the framed home path after login-profile stdout noise', () => {
    const stdout = [
      'Welcome to devbox',
      '/opt/homebrew/bin',
      '',
      '__ORCA_AGENT_HOME__=/srv/custom/grok///',
      '',
      '__ORCA_AGENT_HOME_END__',
      ''
    ].join('\n')

    expect(extractLoginShellAgentHome(stdout)).toBe('/srv/custom/grok')
  })

  it('preserves start marker text embedded inside a valid path', () => {
    const stdout = [
      'Welcome to devbox',
      '',
      '__ORCA_AGENT_HOME__=/srv/__ORCA_AGENT_HOME__=/other',
      '',
      '__ORCA_AGENT_HOME_END__',
      ''
    ].join('\n')

    expect(extractLoginShellAgentHome(stdout)).toBe('/srv/__ORCA_AGENT_HOME__=/other')
  })

  it('returns null when the variable is unset even if profile stdout contains a path', () => {
    const stdout = [
      '/opt/homebrew/bin',
      '',
      '__ORCA_AGENT_HOME__=',
      '__ORCA_AGENT_HOME_END__',
      ''
    ].join('\n')

    expect(extractLoginShellAgentHome(stdout)).toBeNull()
  })

  it('handles CRLF and rejects embedded newlines, markers, trailing CR, or truncated output', () => {
    expect(
      extractLoginShellAgentHome(
        'banner\r\n__ORCA_AGENT_HOME__=/srv/kiro\r\n\r\n__ORCA_AGENT_HOME_END__\r\n'
      )
    ).toBe('/srv/kiro')

    expect(
      extractLoginShellAgentHome(
        '\n__ORCA_AGENT_HOME__=/srv/grok\n/other\n\n__ORCA_AGENT_HOME_END__\n'
      )
    ).toBeNull()

    expect(
      extractLoginShellAgentHome(
        '\n__ORCA_AGENT_HOME__=/srv/grok\n__ORCA_AGENT_HOME_END__\n/other\n\n__ORCA_AGENT_HOME_END__\n'
      )
    ).toBeNull()

    expect(
      extractLoginShellAgentHome('\n__ORCA_AGENT_HOME__=/srv/grok\r\n\n__ORCA_AGENT_HOME_END__\n')
    ).toBeNull()

    expect(
      extractLoginShellAgentHome(
        `\n__ORCA_AGENT_HOME__=/${'a'.repeat(4096)}\n__ORCA_AGENT_HOME_END__\n`
      )
    ).toBeNull()

    expect(extractLoginShellAgentHome('\n__ORCA_AGENT_HOME__=/srv/grok\n')).toBeNull()
  })
})
