import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { McpServer } from '../acp/generated/acp-protocol.generated'
import {
  scopeAntigravityAcpMcpServerName,
  scopeAntigravityAcpMcpServers,
  wrapAntigravityAcpMcpServers
} from './antigravity-acp-mcp-servers'
import { readAntigravityOwnHttpMcpServersForEnv } from './antigravity-own-mcp-servers'

const stdioServer = (name: string, secret: string): McpServer => ({
  name,
  command: 'node',
  args: ['correspondence.js'],
  env: [{ name: 'API_KEY', value: secret }]
})

const relayedHttpServer = (name: string, port: number, path: string, token: string): McpServer => ({
  type: 'http',
  name,
  url: `http://127.0.0.1:${port}${path}`,
  headers: [{ name: 'authorization', value: `Bearer ${token}` }]
})

describe('Antigravity ACP MCP server isolation scoping', () => {
  it('never registers un-suffixed names and isolates same-named servers across bots, host list, and configs', async () => {
    const botAStdio = stdioServer('correspondence', 'secret-a')
    const botBStdio = stdioServer('correspondence', 'secret-b')
    const botAClone = stdioServer('correspondence', 'secret-a')
    const botARelay = relayedHttpServer(
      'correspondence',
      51001,
      '/bot-tools/cred1234/mcp?normalize=array-items',
      'tok-a'
    )
    const botBRelay = relayedHttpServer(
      'correspondence',
      51001,
      '/mcp-servers/shared99/mcp?normalize=array-items',
      'tok-b'
    )
    const hostRelay = relayedHttpServer(
      'correspondence',
      51001,
      '/mcp-servers/shared99/mcp?normalize=array-items',
      'tok-host'
    )

    const [scopedA] = await wrapAntigravityAcpMcpServers('antigravity', [botAStdio], '/tmp', {
      launcher: null,
      botId: 'bot-a'
    })
    const [scopedB] = await wrapAntigravityAcpMcpServers('antigravity', [botBStdio], '/tmp', {
      launcher: null,
      botId: 'bot-b'
    })
    // Identical server definition under a different bot must still get a distinct name.
    const [scopedBWithAConfig] = await wrapAntigravityAcpMcpServers(
      'antigravity',
      [botAClone],
      '/tmp',
      { launcher: null, botId: 'bot-b' }
    )
    const [scopedARelay] = await wrapAntigravityAcpMcpServers('antigravity', [botARelay], '/tmp', {
      launcher: null,
      botId: 'bot-a'
    })
    const [scopedBHostRelay] = await wrapAntigravityAcpMcpServers(
      'antigravity',
      [botBRelay],
      '/tmp',
      { launcher: null, botId: 'bot-b' }
    )
    const [scopedHostRelay] = await wrapAntigravityAcpMcpServers(
      'antigravity',
      [hostRelay],
      '/tmp',
      { launcher: null, botId: null }
    )

    const names = [
      scopedA!.name,
      scopedB!.name,
      scopedBWithAConfig!.name,
      scopedARelay!.name,
      scopedBHostRelay!.name,
      scopedHostRelay!.name
    ]
    for (const name of names) {
      expect(name).toMatch(/^correspondence_[0-9a-f]{8}$/)
      expect(name).not.toBe('correspondence')
    }
    expect(new Set(names).size).toBe(names.length)

    // Non-Antigravity agents keep their un-suffixed logical names.
    expect(scopeAntigravityAcpMcpServers('claude', [botAStdio], { botId: 'bot-a' })).toEqual([
      botAStdio
    ])
  })

  it('keeps relayed server names stable across restart port/token rotation and Windows launcher wrapping', async () => {
    const boot1 = relayedHttpServer(
      'correspondence',
      51001,
      '/bot-tools/cred1234/mcp?normalize=array-items',
      'token-boot-1'
    )
    const boot2 = relayedHttpServer(
      'correspondence',
      59876,
      '/bot-tools/cred1234/mcp?normalize=array-items',
      'token-boot-2'
    )
    const differentCredential = relayedHttpServer(
      'correspondence',
      59876,
      '/bot-tools/cred5678/mcp?normalize=array-items',
      'token-boot-2'
    )

    const name1 = scopeAntigravityAcpMcpServerName(boot1, { botId: 'bot-a' })
    const name2 = scopeAntigravityAcpMcpServerName(boot2, { botId: 'bot-a' })
    const nameChanged = scopeAntigravityAcpMcpServerName(differentCredential, { botId: 'bot-a' })
    expect(name1).toBe(name2)
    expect(nameChanged).not.toBe(name1)

    // Wrapping stdio behind a Windows .cmd launcher must keep the exact same scoped name.
    const raw = stdioServer('correspondence', 'secret-a')
    const [unwrapped] = await wrapAntigravityAcpMcpServers('antigravity', [raw], '/tmp', {
      launcher: null,
      botId: 'bot-a'
    })
    const [wrappedWin] = await wrapAntigravityAcpMcpServers('antigravity', [raw], '/tmp', {
      launcher: 'C:\\Users\\alice\\AppData\\Local\\Programs\\Orca\\orca.cmd',
      platform: 'win32',
      botId: 'bot-a'
    })
    expect(wrappedWin!.name).toBe(unwrapped!.name)
    expect('command' in wrappedWin! && wrappedWin.command).toBe('cmd')
  })

  it('clamps names over 55 chars to <= 64 chars without colliding on shared prefixes', () => {
    const prefix = 'a'.repeat(55)
    const first = scopeAntigravityAcpMcpServerName(stdioServer(`${prefix}-one`, 's'), {
      botId: 'bot-a'
    })
    const second = scopeAntigravityAcpMcpServerName(stdioServer(`${prefix}-two`, 's'), {
      botId: 'bot-a'
    })
    expect(first.length).toBe(64)
    expect(second.length).toBe(64)
    expect(first).not.toBe(second)
  })
})

describe('Antigravity user mcp_config.json HTTP/SSE preloading reader', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads enabled HTTP/SSE entries across url/serverUrl/server_url, JSONC, and extra agy keys while skipping stdio, disabled, and non-HTTP URLs', async () => {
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
            "server_url": "https://events.example.com/sse",
          },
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

  it('relocates to Orca-owned GEMINI_HOME and handles case-insensitive Windows home env vars', async () => {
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
        { gemini_home: orcaHome, UserProfile: userHome },
        'win32'
      )
    ).toEqual([
      { type: 'http', name: 'orcaOnly', url: 'https://orca.example.com/mcp', headers: [] }
    ])

    // Non-Orca GEMINI_HOME is ignored by agy, so the user profile's .gemini config is read instead.
    expect(
      await readAntigravityOwnHttpMcpServersForEnv(
        { GEMINI_HOME: join(root, 'other'), UserProfile: userHome },
        'win32'
      )
    ).toEqual([
      { type: 'http', name: 'hostOnly', url: 'https://host.example.com/mcp', headers: [] }
    ])
  })
})
