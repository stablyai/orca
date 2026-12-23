import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  readAntigravityOwnHttpMcpServers,
  readAntigravityOwnHttpMcpServersForEnv
} from './antigravity-own-mcp-servers'

describe('readAntigravityOwnHttpMcpServersForEnv', () => {
  const dirs: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('forwards the HTTP servers only to an agy that does not load them itself', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agy-own-mcp-version-'))
    dirs.push(home)
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true })
    writeFileSync(
      join(home, '.gemini', 'config', 'mcp_config.json'),
      '{"mcpServers":{"local":{"serverUrl":"http://127.0.0.1:8080/mcp"}}}'
    )
    const read = (version: string | null) =>
      readAntigravityOwnHttpMcpServers({
        cwd: home,
        env: { HOME: home, USERPROFILE: home },
        version
      })
    const forwarded = [
      { type: 'http', name: 'local', url: 'http://127.0.0.1:8080/mcp', headers: [] }
    ]

    expect(await read('1.5.25')).toEqual(forwarded)
    expect(await read(null)).toEqual(forwarded)
    expect(await read('1.5.26')).toEqual([])
    expect(await read('1.6.0')).toEqual([])
  })

  it('parses enabled HTTP/SSE entries and skips restricted, invalid-header, server_url, stdio, disabled, and non-HTTP entries', async () => {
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
            "disabledTools": [],
            "tools": { "eager": true },
            "timeoutSeconds": 60,
          },
          "custom-http": {
            "type": "streamable-http",
            "url": "https://api.example.com/mcp",
            "headers": { "Authorization": "Bearer tok" },
          },
          "events": {
            "transport": "sse",
            "url": "https://events.example.com/sse",
          },
          "restricted-disabled": {
            "url": "https://restricted1.example.com/mcp",
            "disabledTools": ["delete_file"],
          },
          "restricted-enabled": {
            "serverUrl": "https://restricted2.example.com/mcp",
            "enabledTools": ["read_file"],
          },
          "restricted-enabled-empty": {
            "serverUrl": "https://restricted3.example.com/mcp",
            "enabledTools": [],
          },
          "bad-headers": {
            "url": "https://bad-headers.example.com/mcp",
            "headers": { "Authorization": "Bearer tok", "invalid": 42 },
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

  it('returns [] for missing, malformed, or unreadable config files', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const missingHome = mkdtempSync(join(tmpdir(), 'agy-own-missing-'))
    const brokenHome = mkdtempSync(join(tmpdir(), 'agy-own-broken-'))
    const unreadableHome = mkdtempSync(join(tmpdir(), 'agy-own-unreadable-'))
    dirs.push(missingHome, brokenHome, unreadableHome)

    expect(await readAntigravityOwnHttpMcpServersForEnv({ HOME: missingHome }, 'linux')).toEqual([])

    const brokenDir = join(brokenHome, '.gemini', 'config')
    mkdirSync(brokenDir, { recursive: true })
    writeFileSync(join(brokenDir, 'mcp_config.json'), '{ "mcpServers": ')
    expect(await readAntigravityOwnHttpMcpServersForEnv({ HOME: brokenHome }, 'linux')).toEqual([])

    // A directory at the config file path forces a real read failure (EISDIR) across platforms.
    mkdirSync(join(unreadableHome, '.gemini', 'config', 'mcp_config.json'), { recursive: true })
    expect(await readAntigravityOwnHttpMcpServersForEnv({ HOME: unreadableHome }, 'linux')).toEqual(
      []
    )
  })
})
