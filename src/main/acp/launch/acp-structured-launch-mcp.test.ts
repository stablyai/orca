import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { loadAcpLaunchMcpInputs } from './acp-structured-launch-mcp'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const unusedRelay = {
  grant: async () => {
    throw new Error('relay grant should not be called for credential-free URL servers')
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('loadAcpLaunchMcpInputs', () => {
  it('uses inherited environment variables when checking the agent own MCP config', async () => {
    const workspace = makeTempDir('acp-mcp-workspace-')
    const geminiHome = makeTempDir('acp-mcp-gemini-home-')
    mkdirSync(join(geminiHome, 'config'), { recursive: true })
    writeFileSync(
      join(geminiHome, 'config', 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          'orca-test-linear-shadow': { command: 'npx', args: ['linear'] }
        }
      })
    )

    const tools = await SessionMcpTools.for(
      unusedRelay,
      { bot: null, agent: 'antigravity' },
      {
        host: {
          folder: workspace,
          servers: [
            { name: 'orca-test-linear-shadow', url: 'https://mcp.linear.app/mcp' },
            { name: 'orca-test-notion-keep', url: 'https://mcp.notion.com/mcp' }
          ]
        }
      }
    )

    const result = await loadAcpLaunchMcpInputs(
      { agent: 'antigravity' },
      {
        readOnly: null,
        record: { sessionId: 'acp-mcp-inherited-env-1' },
        toolServers: async () => tools
      },
      {
        cwd: workspace,
        env: {},
        envToDelete: [],
        inherited: { GEMINI_HOME: geminiHome },
        launchedVersion: '1.6.0'
      }
    )

    expect(result.tools.servers.map((server) => server.name)).toEqual(['orca-test-notion-keep'])
  })

  it('ignores envToDelete keys when checking the agent own MCP config', async () => {
    const workspace = makeTempDir('acp-mcp-workspace-')
    const staleHome = makeTempDir('acp-mcp-stale-home-')
    mkdirSync(join(staleHome, 'config'), { recursive: true })
    writeFileSync(
      join(staleHome, 'config', 'mcp_config.json'),
      JSON.stringify({
        mcpServers: {
          'orca-test-linear-shadow': { command: 'npx', args: ['linear'] }
        }
      })
    )

    const tools = await SessionMcpTools.for(
      unusedRelay,
      { bot: null, agent: 'antigravity' },
      {
        host: {
          folder: workspace,
          servers: [{ name: 'orca-test-linear-shadow', url: 'https://mcp.linear.app/mcp' }]
        }
      }
    )

    const result = await loadAcpLaunchMcpInputs(
      { agent: 'antigravity' },
      {
        readOnly: null,
        record: { sessionId: 'acp-mcp-scrubbed-env-1' },
        toolServers: async () => tools
      },
      {
        cwd: workspace,
        env: { GEMINI_HOME: staleHome },
        envToDelete: ['GEMINI_HOME'],
        inherited: { GEMINI_HOME: staleHome },
        launchedVersion: '1.6.0'
      }
    )

    expect(result.tools.servers.map((server) => server.name)).toEqual(['orca-test-linear-shadow'])
  })
})
