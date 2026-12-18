import { describe, expect, it } from 'vitest'
import { removeTomlMcpServers } from './toml-mcp-server-removal'

const remove = (text: string, ...names: string[]) =>
  removeTomlMcpServers(text, 'mcp_servers', new Set(names))

describe('removeTomlMcpServers', () => {
  it('removes every spelling of the server and keeps all other bytes', () => {
    const config = [
      '# my codex config',
      'model = "o3"',
      'mcp_servers.github.enabled = true',
      '',
      '[mcp_servers.github]',
      '# the GitHub server',
      'command = "npx"',
      'args = [',
      '  "-y",',
      '  "[not.a.header]",',
      ']',
      '',
      '[mcp_servers.github.env]',
      'GITHUB_TOKEN = "t"',
      '',
      '# kept: describes the next table',
      '[mcp_servers.linear]',
      'url = "https://mcp.linear.app/mcp"',
      '',
      '[mcp_servers]',
      'github.startup_timeout_sec = 9',
      'figma = { url = "https://figma.com/mcp" }',
      'context7 = { url = "https://mcp.context7.com/mcp" }',
      ''
    ].join('\n')
    expect(remove(config, 'github', 'figma')).toBe(
      [
        '# my codex config',
        'model = "o3"',
        '',
        '# kept: describes the next table',
        '[mcp_servers.linear]',
        'url = "https://mcp.linear.app/mcp"',
        '',
        '[mcp_servers]',
        'context7 = { url = "https://mcp.context7.com/mcp" }',
        ''
      ].join('\n')
    )
  })

  it('drops comments above a removed sub-table or a following removed server', () => {
    const config = [
      'model = "o3"',
      '',
      '[mcp_servers.github]',
      'command = "npx"',
      '',
      '# GitHub auth env',
      '[mcp_servers.github.env]',
      'GITHUB_TOKEN = "t"',
      '',
      '# Figma MCP server',
      '[mcp_servers.figma]',
      'url = "https://figma.com/mcp"',
      '',
      '# kept: describes the next table',
      '[mcp_servers.linear]',
      'url = "https://mcp.linear.app/mcp"',
      ''
    ].join('\n')
    expect(remove(config, 'github', 'figma')).toBe(
      [
        'model = "o3"',
        '',
        '# kept: describes the next table',
        '[mcp_servers.linear]',
        'url = "https://mcp.linear.app/mcp"',
        ''
      ].join('\n')
    )
    expect(
      remove('a = 1\n\n[mcp_servers.x]\nc = "x"\n\n# env\n[mcp_servers.x.env]\nK = "v"\n', 'x')
    ).toBe('a = 1\n')
  })

  it('drops only the comments directly above a removed table that follows a removed table', () => {
    expect(
      remove(
        'model = "o3"\n\n[mcp_servers.github]\ncommand = "npx"\n\n# ===== Section =====\n\n# figma\n[mcp_servers.figma]\nurl = "x"\n\n[profile]\na = 1\n',
        'github',
        'figma'
      )
    ).toBe('model = "o3"\n\n# ===== Section =====\n\n[profile]\na = 1\n')
  })

  it('keeps CRLF and drops the gap a trailing table leaves', () => {
    expect(
      remove('a = 1\r\n\r\n[mcp_servers.x]\r\ncommand = "x"\r\n\r\n[b]\r\nc = 2\r\n', 'x')
    ).toBe('a = 1\r\n\r\n[b]\r\nc = 2\r\n')
    expect(remove('a = 1\n\n[mcp_servers."my.server"]\nurl = "https://x.dev"\n', 'my.server')).toBe(
      'a = 1\n'
    )
  })

  it('keeps comments after the last removed table but not multiline value lines', () => {
    const trailing = '\n# [mcp_servers.old]\n# command = "old"\n\n# vim: ft=toml\n'
    for (const eol of ['\n', '\r\n']) {
      const config = `model = "o3"\n\n[mcp_servers.x]\ncommand = "x"\n${trailing}`
      expect(remove(config.replaceAll('\n', eol), 'x')).toBe(
        `model = "o3"\n${trailing}`.replaceAll('\n', eol)
      )
    }
    const script = '[mcp_servers.x]\nscript = """\n# step\n#"""\n'
    expect(remove(`a = 1\n\n${script}\n[b]\nc = 2\n`, 'x')).toBe('a = 1\n\n[b]\nc = 2\n')
    expect(remove(`a = 1\n\n${script}`, 'x')).toBe('a = 1\n')
  })

  it('refuses a server inside an inline root table', () => {
    expect(remove('mcp_servers = { x = { command = "x" } }\n', 'x')).toBeNull()
  })
})
