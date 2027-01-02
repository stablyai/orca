import { describe, expect, it } from 'vitest'
import { customAcpAgentIcon, isValidCustomAcpIconUrl } from './custom-acp-agent-icon'
import {
  customAcpAgentIdFromName,
  customAcpAgentPermissionModes,
  formatCustomAcpArgsText,
  formatCustomAcpEnvText,
  isValidCustomAcpAgentId,
  normalizeCustomAcpAgents,
  parseCustomAcpArgsText,
  parseCustomAcpEnvText
} from './custom-acp-agents'

const SAMPLE_SVG_DATA_URL = `data:image/svg+xml;base64,${Buffer.from(
  '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M2 2h20v20H2z"/></svg>',
  'utf8'
).toString('base64')}`

describe('custom-acp-agents', () => {
  it('rejects built-in ids and namespace-unsafe characters', () => {
    expect(isValidCustomAcpAgentId('claude')).toBe(false)
    expect(isValidCustomAcpAgentId('opencode')).toBe(false)
    expect(isValidCustomAcpAgentId('mistral-vibe')).toBe(false)
    expect(isValidCustomAcpAgentId('dsb')).toBe(false)
    expect(isValidCustomAcpAgentId('custom:foo')).toBe(false)
    expect(isValidCustomAcpAgentId('custom/foo')).toBe(false)
    expect(isValidCustomAcpAgentId('123-starts-with-digit')).toBe(false)
    expect(isValidCustomAcpAgentId('custom-mistral-vibe')).toBe(true)
    expect(isValidCustomAcpAgentId('my_acp_agent_2')).toBe(true)
  })

  it('normalizes valid entries, drops invalid/duplicate/reserved rows, and canonicalizes fields', () => {
    const normalized = normalizeCustomAcpAgents([
      {
        id: 'custom-vibe',
        name: '  Mistral Vibe  ',
        command: '  vibe-acp ',
        args: ['--flag', 'value'],
        env: { MISTRAL_API_KEY: 'secret-123' },
        fullAccessArgs: ['--yolo'],
        permissionModes: { ask: 'default', 'full-access': 'bypass' },
        loginCommand: ['vibe', 'login']
      },
      // Duplicate id dropped
      {
        id: 'custom-vibe',
        name: 'Duplicate',
        command: 'other',
        args: []
      },
      // Built-in shadow dropped
      {
        id: 'opencode',
        name: 'Shadow',
        command: 'opencode',
        args: ['acp']
      },
      // Control character / newline dropped
      {
        id: 'custom-bad',
        name: 'Bad\nName',
        command: 'foo',
        args: []
      }
    ])

    expect(normalized).toEqual([
      {
        id: 'custom-vibe',
        name: 'Mistral Vibe',
        command: 'vibe-acp',
        args: ['--flag', 'value'],
        env: { MISTRAL_API_KEY: 'secret-123' },
        fullAccessArgs: ['--yolo'],
        permissionModes: { ask: 'default', 'full-access': 'bypass' },
        loginCommand: ['vibe', 'login']
      }
    ])
  })

  it('drops "Copy as path" quotes from a Windows command path and keeps other quotes', () => {
    const typed = [
      '"C:\\Program Files\\Agent\\agent.exe"',
      '"\\\\server\\share\\agent.exe"',
      '"agent"',
      '"/usr/local/bin/agent"'
    ]
    const agents = normalizeCustomAcpAgents(
      typed.map((command, index) => ({ id: `agent-${index}`, name: `Agent ${index}`, command }))
    )

    expect(agents.map((agent) => agent.command)).toEqual([
      'C:\\Program Files\\Agent\\agent.exe',
      '\\\\server\\share\\agent.exe',
      '"agent"',
      '"/usr/local/bin/agent"'
    ])
  })

  it('derives clean non-colliding slugs from display names without custom- prefix', () => {
    expect(customAcpAgentIdFromName('Junie')).toBe('junie')
    expect(customAcpAgentIdFromName('fast-agent')).toBe('fast-agent')
    expect(customAcpAgentIdFromName('Gemini CLI')).toBe('gemini-cli')
    expect(customAcpAgentIdFromName('Éditeur Größe')).toBe('editeur-grosse')
    // Reserved built-in TuiAgent ids suffix `-acp` instead of shadowing the built-in.
    expect(customAcpAgentIdFromName('Mistral Vibe')).toBe('mistral-vibe-acp')
    expect(customAcpAgentIdFromName('Mistral Vibe', ['mistral-vibe-acp'])).toBe(
      'mistral-vibe-acp-2'
    )
    expect(customAcpAgentIdFromName('OpenCode')).toBe('opencode-acp')
    expect(customAcpAgentIdFromName('3PO Agent')).toBe('acp-3po-agent')
    expect(customAcpAgentIdFromName('   ')).toBe('acp-agent')
  })

  it('validates https/SVG data icon URLs and falls back to legacy registry icons', () => {
    expect(isValidCustomAcpIconUrl('https://cdn.example.com/icon.svg')).toBe(true)
    expect(isValidCustomAcpIconUrl(SAMPLE_SVG_DATA_URL)).toBe(true)
    expect(isValidCustomAcpIconUrl('http://insecure.example.com/icon.svg')).toBe(false)
    expect(isValidCustomAcpIconUrl('javascript:alert(1)')).toBe(false)
    expect(isValidCustomAcpIconUrl('data:text/html;base64,PGh0bWw+')).toBe(false)

    expect(customAcpAgentIcon({ iconUrl: SAMPLE_SVG_DATA_URL, iconMonochrome: true })).toEqual({
      url: SAMPLE_SVG_DATA_URL,
      monochrome: true
    })
    expect(customAcpAgentIcon({ iconUrl: 'https://example.com/logo.png' })).toEqual({
      url: 'https://example.com/logo.png',
      monochrome: false
    })
    expect(customAcpAgentIcon({ registry: { icon: 'https://cdn.example.com/mark.svg' } })).toEqual({
      url: 'https://cdn.example.com/mark.svg',
      monochrome: true
    })
    expect(customAcpAgentIcon({})).toBeNull()
  })

  it('resolves default Orca-enforced or declared permission modes in canonical order', () => {
    expect(customAcpAgentPermissionModes({})).toEqual(['ask', 'full-access'])
    expect(
      customAcpAgentPermissionModes({
        permissionModes: { 'full-access': 'bypass', ask: 'default', 'accept-edits': 'edit' }
      })
    ).toEqual(['ask', 'accept-edits', 'full-access'])
  })

  it('round-trips quoted shell args and parses KEY=value env blocks', () => {
    const args = ['--model', 'claude 3.7', '--prompt=hello "world"', 'acp']
    expect(parseCustomAcpArgsText(formatCustomAcpArgsText(args), 'linux')).toEqual(args)
    expect(parseCustomAcpArgsText("acp --note 'two words'", 'linux')).toEqual([
      'acp',
      '--note',
      'two words'
    ])

    const parsedEnv = parseCustomAcpEnvText(
      '# comment\nAPI_KEY=abc=123\nEMPTY=\nBAD LINE\n1BAD=val\n'
    )
    expect(parsedEnv.env).toEqual({ API_KEY: 'abc=123', EMPTY: '' })
    expect(parsedEnv.invalidLines).toEqual(['BAD LINE', '1BAD=val'])
    expect(formatCustomAcpEnvText(parsedEnv.env)).toBe('API_KEY=abc=123\nEMPTY=')
  })

  it('reads an env value pasted from a .env file without its quotes', () => {
    // Why: the agent got `"sk-abc"`, quotes included, as its key.
    const pasted = ['API_KEY="sk-abc"', "BASE_URL= 'https://x.test' ", 'PAIR="a" "b"', 'OPEN="a']
    expect(parseCustomAcpEnvText(pasted.join('\r\n'))).toEqual({
      env: { API_KEY: 'sk-abc', BASE_URL: 'https://x.test', PAIR: '"a" "b"', OPEN: '"a' },
      invalidLines: []
    })

    // A value that has quotes of its own is written inside the other kind, so a save keeps it.
    const literal = { JSON_TEXT: '"x"', NAME: "'y'", PLAIN: 'a b', MIXED: `"it's"` }
    expect(formatCustomAcpEnvText(literal)).toBe(
      `JSON_TEXT='"x"'\nNAME="'y'"\nPLAIN=a b\nMIXED='"it's"'`
    )
    expect(parseCustomAcpEnvText(formatCustomAcpEnvText(literal)).env).toEqual(literal)
  })

  it('keeps the backslashes of bare paths on a Windows host only', () => {
    const typed = String.raw`C:\tools\a.json \\server\share\ {\"a\":1}`
    const args = ['C:\\tools\\a.json', '\\\\server\\share\\', '{"a":1}']
    expect(parseCustomAcpArgsText(typed, 'win32')).toEqual(args)
    expect(parseCustomAcpArgsText(formatCustomAcpArgsText(args), 'win32')).toEqual(args)
    expect(parseCustomAcpArgsText(String.raw`my\ file \$HOME`, 'linux')).toEqual([
      'my file',
      '$HOME'
    ])
  })
})
