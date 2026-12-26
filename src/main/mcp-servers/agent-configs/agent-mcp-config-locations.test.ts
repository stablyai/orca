import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentMcpConfigLocations } from './agent-mcp-config-locations'
import { readAgentMcpServers } from './agent-mcp-config-read'

let tempHome: string | null = null

afterEach(() => {
  if (tempHome) {
    rmSync(tempHome, { recursive: true, force: true })
    tempHome = null
  }
})

describe('agentMcpConfigLocations (pi)', () => {
  it('expands a leading tilde in PI_CODING_AGENT_DIR', async () => {
    const homeDir = join(tmpdir(), 'orca-pi-mcp-home')
    const locations = await agentMcpConfigLocations('pi', {
      homeDir,
      env: { PI_CODING_AGENT_DIR: '~/.pi-work' },
      platform: process.platform
    })
    expect(locations).toEqual([
      {
        agent: 'pi',
        path: join(homeDir, '.pi-work', 'mcp.json'),
        format: 'json',
        scope: 'user'
      }
    ])
  })

  it('expands a bare tilde in PI_CODING_AGENT_DIR', async () => {
    const homeDir = join(tmpdir(), 'orca-pi-mcp-home')
    const locations = await agentMcpConfigLocations('pi', {
      homeDir,
      env: { PI_CODING_AGENT_DIR: '~' },
      platform: process.platform
    })
    expect(locations[0]?.path).toBe(join(homeDir, 'mcp.json'))
  })

  it('keeps non-leading-tilde and blank PI_CODING_AGENT_DIR values unchanged', async () => {
    const homeDir = join(tmpdir(), 'orca-pi-mcp-home')
    const [otherUser] = await agentMcpConfigLocations('pi', {
      homeDir,
      env: { PI_CODING_AGENT_DIR: '~other/pi' },
      platform: process.platform
    })
    expect(otherUser?.path).toBe(join('~other/pi', 'mcp.json'))

    const [blank] = await agentMcpConfigLocations('pi', {
      homeDir,
      env: { PI_CODING_AGENT_DIR: '   ' },
      platform: process.platform
    })
    expect(blank?.path).toBe(join(homeDir, '.pi', 'agent', 'mcp.json'))
  })

  it('reads Pi MCP servers from a tilde-prefixed PI_CODING_AGENT_DIR', async () => {
    tempHome = mkdtempSync(join(tmpdir(), 'orca-pi-mcp-read-'))
    const agentDir = join(tempHome, '.pi-work')
    mkdirSync(agentDir, { recursive: true })
    const configPath = join(agentDir, 'mcp.json')
    writeFileSync(configPath, '{ "mcpServers": { "docs": { "url": "https://docs.dev/mcp" } } }')

    const servers = await readAgentMcpServers('pi', {
      homeDir: tempHome,
      env: { PI_CODING_AGENT_DIR: '~/.pi-work' },
      platform: process.platform
    })
    expect(servers).toHaveLength(1)
    expect(servers[0]?.configName).toBe('docs')
    expect(servers[0]?.source.path).toBe(configPath)
  })
})
