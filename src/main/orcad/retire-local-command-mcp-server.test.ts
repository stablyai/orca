import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncHostMcpServers, type HostMcpSyncPaths } from '../agent-mcp-sync/host/host-mcp-sync'
import { retireLocalCommandMcpServer } from './retire-local-command-mcp-server'

let dir: string
let paths: HostMcpSyncPaths

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  dir = mkdtempSync(join(tmpdir(), 'retire-lc-mcp-'))
  paths = {
    claudeConfig: join(dir, '.claude.json'),
    codexConfig: join(dir, '.codex', 'config.toml'),
    ledger: join(dir, 'userData', 'mcp-sync-ledger.json')
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const server = { command: '/opt/orca/bin/orca', args: ['local-command', 'mcp'] }

describe('retireLocalCommandMcpServer', () => {
  it('removes the server an older orcad registered and keeps everything else', async () => {
    writeFileSync(
      paths.claudeConfig,
      JSON.stringify({ mcpServers: { mine: { command: 'npx', args: ['mine'] } } })
    )
    mkdirSync(join(dir, '.codex'))
    writeFileSync(paths.codexConfig, '[mcp_servers.mine]\ncommand = "npx"\n')
    // What the removed registration did on every cloud orcad start.
    await syncHostMcpServers(
      {
        claude: { 'orca-local-commands': { type: 'stdio', ...server } },
        codex: { 'orca-local-commands': { ...server, tool_timeout_sec: 900 } },
        syncer: 'orca-local-commands'
      },
      { paths, commandExists: async () => true, resolves: async () => true }
    )
    expect(readFileSync(paths.claudeConfig, 'utf8')).toContain('local-command')
    expect(readFileSync(paths.codexConfig, 'utf8')).toContain('local-command')

    await retireLocalCommandMcpServer(paths)

    const claude = JSON.parse(readFileSync(paths.claudeConfig, 'utf8'))
    expect(claude.mcpServers).toEqual({ mine: { command: 'npx', args: ['mine'] } })
    const codex = readFileSync(paths.codexConfig, 'utf8')
    expect(codex).not.toContain('local-command')
    expect(codex).toContain('[mcp_servers.mine]')
  })

  it('leaves a workspace that never had the server untouched', async () => {
    await retireLocalCommandMcpServer(paths)
    expect(existsSync(paths.claudeConfig)).toBe(false)
    expect(existsSync(paths.codexConfig)).toBe(false)
    expect(existsSync(dirname(paths.ledger))).toBe(false)
  })
})
