import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readAntigravityOwnHttpMcpServersForEnv } from './antigravity-own-mcp-servers'

describe('readAntigravityOwnHttpMcpServersForEnv', () => {
  const dirs: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('parses enabled HTTP/SSE entries and skips server_url, stdio, disabled, and non-HTTP URLs', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-own-mcp-'))
    dirs.push(home)
    const configDir = join(home, '.gemini', 'config')
    mkdirSync(configDir, { recursive: true })
    writeFileSync(
      join(configDir, 'mcp_config.json'),
      `\uFEFF{
        // agy mcp add format + eager tools option
        "mcpServers": {
          "figma": {
            "disabled": false,
            "serverUrl": "https://mcp.figma.com/mcp",
            "tools": { "eager": true },
            "timeoutSeconds": 60,
          },
          "custom-http": {
            "type": "streamable-http",
            "url": "https://api.example.com/mcp",
            "headers": { "Authorization": "Bearer tok", "ignored": 42 },
          },
          "events": {
            "transport": "sse",
            "url": "https://events.example.com/sse",
          },
          "ignored-snake": { "server_url": "https://ignored.example.com/mcp" },
          "off-disabled": { "serverUrl": "https://off1.example.com/mcp", "disabled": true },
          "off-enabled": { "url": "https://off2.example.com/mcp", "enabled": false },
          "local-stdio": { "command": "npx", "args": ["-y", "playwright-mcp"] },
          "bad-scheme": { "url": "file:///etc/passwd" },
          "bad-type": { "type": "stdio", "url": "https://ignored.example.com/mcp" },
        },
      }`
    )

    const servers = await readAntigravityOwnHttpMcpServersForEnv({ HOME: home }, 'linux')
    expect(servers).toEqual([
      { type: 'http', name: 'figma', url: 'https://mcp.figma.com/mcp', headers: [] },
      {
        type: 'http',
        name: 'custom-http',
        url: 'https://api.example.com/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer tok' }]
      },
      { type: 'sse', name: 'events', url: 'https://events.example.com/sse', headers: [] }
    ])
  })

  it('resolves Orca-owned GEMINI_HOME and ignores non-Orca GEMINI_HOME', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-own-home-'))
    dirs.push(root)
    const orcaHome = join(root, 'antigravity-agy-chat')
    const userHome = join(root, 'win-user')
    mkdirSync(join(orcaHome, 'config'), { recursive: true })
    mkdirSync(join(userHome, '.gemini', 'config'), { recursive: true })
    writeFileSync(
      join(orcaHome, 'config', 'mcp_config.json'),
      JSON.stringify({ mcpServers: { orcaOnly: { url: 'https://orca.example.com/mcp' } } })
    )
    writeFileSync(
      join(userHome, '.gemini', 'config', 'mcp_config.json'),
      JSON.stringify({ mcpServers: { hostOnly: { serverUrl: 'https://host.example.com/mcp' } } })
    )

    expect(
      await readAntigravityOwnHttpMcpServersForEnv(
        { GEMINI_HOME: orcaHome, USERPROFILE: userHome },
        'win32'
      )
    ).toEqual([
      { type: 'http', name: 'orcaOnly', url: 'https://orca.example.com/mcp', headers: [] }
    ])

    expect(
      await readAntigravityOwnHttpMcpServersForEnv(
        { GEMINI_HOME: join(root, 'other'), USERPROFILE: userHome },
        'win32'
      )
    ).toEqual([
      { type: 'http', name: 'hostOnly', url: 'https://host.example.com/mcp', headers: [] }
    ])
  })

  it('returns [] for a missing file and null on read or parse failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const missingHome = mkdtempSync(join(tmpdir(), 'agy-own-missing-'))
    const brokenHome = mkdtempSync(join(tmpdir(), 'agy-own-broken-'))
    const unreadableHome = mkdtempSync(join(tmpdir(), 'agy-own-unreadable-'))
    dirs.push(missingHome, brokenHome, unreadableHome)

    expect(await readAntigravityOwnHttpMcpServersForEnv({ HOME: missingHome }, 'linux')).toEqual([])
    expect(warn).not.toHaveBeenCalled()

    const brokenDir = join(brokenHome, '.gemini', 'config')
    mkdirSync(brokenDir, { recursive: true })
    writeFileSync(join(brokenDir, 'mcp_config.json'), '{ "mcpServers": ')
    expect(await readAntigravityOwnHttpMcpServersForEnv({ HOME: brokenHome }, 'linux')).toBeNull()

    // A directory at the config file path forces a real read failure (EISDIR) across platforms.
    mkdirSync(join(unreadableHome, '.gemini', 'config', 'mcp_config.json'), { recursive: true })
    expect(
      await readAntigravityOwnHttpMcpServersForEnv({ HOME: unreadableHome }, 'linux')
    ).toBeNull()
    expect(warn).toHaveBeenCalledTimes(2)
  })
})
