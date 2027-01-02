import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentMcpServerMergeKey } from '#shared/mcp/agent-mcp-config-entry'
import { previewMcpServersPaste } from '../mcp-server-paste'
import { discoverAgentMcpServers, readAgentMcpServers } from './agent-mcp-config-read'
import { AgentMcpConfigEditError, removeAgentMcpServerEntries } from './agent-mcp-config-removal'
import {
  listAgentMcpServers,
  moveAgentMcpServer,
  type AgentMcpImportHost
} from './agent-mcp-import'

let home: string
const context = () => ({ homeDir: home, env: {}, platform: 'darwin' as const })
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true })
  writeFileSync(join(home, path), text)
}
const read = (path: string) => readFileSync(join(home, path), 'utf8')
const GITHUB = 'https://api.githubcopilot.com/mcp/'

const CLAUDE_JSON = `{
  "numStartups": 4,
  "mcpServers": {
    "github": { "type": "http", "url": "${GITHUB}" },
    "playwright": { "type": "stdio", "command": "npx", "args": ["@playwright/mcp"] }
  },
  "projects": {
    "/work/orca": { "mcpServers": { "db": { "command": "pg-mcp", "args": [] } }, "disabledMcpServers": ["db"] },
    "/work/docs": { "mcpServers": { "db": { "command": "pg-mcp", "args": [] } } },
    "/elsewhere": { "mcpServers": { "lost": { "command": "lost-mcp" } } },
    "/orca-data/bot-tool-sign-in/b1": { "mcpServers": { "bot": { "type": "http", "url": "https://bot.dev/mcp" } } }
  }
}
`
const CODEX_TOML = `# keep me
model = "o3"

[mcp_servers.github]
url = "${GITHUB}"

# about linear
[mcp_servers.linear]
url = "https://mcp.linear.app/mcp"
`

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-mcp-import-'))
  write('.claude.json', CLAUDE_JSON)
  write('.codex/config.toml', CODEX_TOML)
  write(
    '.gemini/settings.json',
    '{ "mcpServers": { "figma": { "httpUrl": "https://mcp.figma.com/mcp" }, "sse": { "url": "https://x.dev/sse" } } }'
  )
  write(
    '.config/opencode/opencode.jsonc',
    '{ // v2\n "mcp": { "servers": { "oc": { "type": "local", "command": ["oc-mcp", "-v"], "environment": { "A": "1" } } } } }'
  )
  write(
    '.config/opencode/opencode.json',
    '{ "mcp": { "oc1": { "type": "remote", "url": "https://oc1.dev/mcp", "enabled": false } } }'
  )
  write(
    '.copilot/mcp-config.json',
    '{ "mcpServers": { "cp": { "type": "local", "command": "cp-mcp", "tools": ["*"] } } }'
  )
  write(
    '.pi/agent/mcp.json',
    '{ "mcpServers": { "pi": { "url": "https://pi.dev/mcp" }, "env": { "url": "https://e.dev/mcp", "headers": { "Authorization": "Bearer ${TOKEN}" } }, "filtered": { "command": "f", "exposure": "direct" } } }'
  )
  write(
    '.grok/config.toml',
    'theme = "dark"\n\n[mcp_servers.grk]\ncommand = "grk"\nargs = ["a"]\nenabled = false\n'
  )
  write(
    '.cursor/mcp.json',
    '{ "mcpServers": { "cur": { "url": "https://cur.dev/mcp" }, "orca-linear": { "command": "/Applications/Orca.app/Contents/Resources/bin/orca", "args": ["mcp", "connect", "linear"] } } }'
  )
  write(
    '.factory/mcp.json',
    '{ "mcpServers": { "drd": { "type": "http", "url": "https://drd.dev/mcp", "disabled": true }, "db": { "command": "pg-mcp", "args": [], "disabled": true } } }'
  )
  write('.config/amp/settings.json', '{ "amp.mcpServers": { "amp": { "command": "amp-mcp" } } }')
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe('agent MCP config discovery and move', () => {
  it('does not offer a disabled Antigravity entry for import', async () => {
    write(
      '.gemini/config/mcp_config.json',
      JSON.stringify({
        mcpServers: {
          enabled: { type: 'http', url: 'https://enabled.example/mcp' },
          disabled: { type: 'http', url: 'https://disabled.example/mcp', disabled: true }
        }
      })
    )
    const host: AgentMcpImportHost = {
      context: context(),
      userDataPath: join(home, 'orca-data'),
      workspaceFor: async () => () => null,
      isOrcaProject: () => false,
      listReaches: async () => () => true
    }

    const rows = await listAgentMcpServers(host)

    expect(rows.find((row) => row.name === 'enabled')?.agents).toEqual(['antigravity'])
    expect(rows.some((row) => row.name === 'disabled')).toBe(false)
    expect(rows.find((row) => row.name === 'drd')?.agents).toEqual(['droid'])
  })

  it('keeps enabled sources when a merged row also has a disabled Antigravity source', async () => {
    write(
      '.gemini/config/mcp_config.json',
      JSON.stringify({
        mcpServers: {
          github: { type: 'http', url: GITHUB, disabled: true },
          'antigravity-only': {
            type: 'http',
            url: 'https://antigravity-only.example/mcp',
            disabled: true
          }
        }
      })
    )
    const host: AgentMcpImportHost = {
      context: context(),
      userDataPath: join(home, 'orca-data'),
      workspaceFor: async () => () => null,
      isOrcaProject: () => false,
      listReaches: async () => () => true
    }

    const rows = await listAgentMcpServers(host)

    expect(rows.find((row) => row.name === 'github')?.agents).toEqual(['claude', 'codex'])
    expect(rows.some((row) => row.name === 'antigravity-only')).toBe(false)
  })

  it('never exposes a project OpenCode file as a movable user source via a relative Windows override', async () => {
    write('project/opencode.json', '{"mcp":{"local":{"type":"local","command":["echo"]}}}')
    const servers = await readAgentMcpServers(
      'opencode',
      { homeDir: home, platform: 'win32', env: { OpenCode_Config: './opencode.json' } },
      { projectPath: join(home, 'project') }
    )
    expect(
      servers.filter((row) => row.configName === 'local').map((row) => row.source.scope)
    ).toEqual(['project'])
  })

  it('moves a server: removes exactly its entries, keeps formatting, and backs each file up', async () => {
    const profile = (id: string, auth: string) =>
      write(
        `orca-data/claude-profiles/${id}/home/.claude.json`,
        `{\n  "mcpServers": {\n    "github": { "type": "http", "url": "${GITHUB}"${auth} },\n    "own": { "command": "own" }\n  }\n}\n`
      )
    profile('same', '')
    profile('edited', ', "headers": { "Authorization": "Bearer mine" }')
    // Orca never launches Gemini CLI with its list, so Gemini keeps its copy.
    const gemini = `{ "mcpServers": { "github": { "httpUrl": "${GITHUB}" } } }`
    write('.gemini/settings.json', gemini)
    const host: AgentMcpImportHost = {
      context: context(),
      userDataPath: join(home, 'orca-data'),
      workspaceFor: async () => (path) =>
        ({
          '/work/orca': { key: 'repo-1', name: 'orca' },
          '/work/docs': { key: 'repo-2', name: 'docs' }
        })[path] ?? null,
      isOrcaProject: (path) => path.startsWith('/orca-data/'),
      listReaches: async () => (agent) => agent !== 'gemini'
    }
    const rows = await listAgentMcpServers(host)
    const row = (name: string) => rows.find((found) => found.name === name)!
    expect([row('db').projectNames, row('db').movable]).toEqual([['docs'], true])
    expect([row('lost').projectNames, row('lost').movable]).toEqual([['elsewhere'], false])
    expect(row('github')).toMatchObject({
      agents: ['claude', 'codex', 'gemini'],
      removesFrom: ['claude', 'codex'],
      projectNames: [],
      movable: true
    })

    const added: unknown[] = []
    const add = async (...args: unknown[]) => added.push(args)
    await moveAgentMcpServer(host, row('github').key, add)
    await moveAgentMcpServer(host, row('db').key, add)
    await moveAgentMcpServer(host, row('grk').key, add)
    expect(added).toEqual([
      [{ name: 'github', url: GITHUB }, { workspaces: null, agentsOff: [] }, false],
      [
        { name: 'db', command: 'pg-mcp', args: [] },
        // Off in orca and in Droid, on in docs: only docs gets it, and Droid stays off.
        { workspaces: { later: false, on: ['repo-2'], off: [] }, agentsOff: ['droid'] },
        false
      ],
      [
        { name: 'grk', command: 'grk', args: ['a'] },
        { workspaces: null, agentsOff: ['grok'] },
        false
      ]
    ])
    // The last server out of a TOML file takes its emptied table with it.
    expect(read('.grok/config.toml')).toBe('theme = "dark"\n')
    expect(read('.claude.json')).toBe(
      CLAUDE_JSON.replace(`\n    "github": { "type": "http", "url": "${GITHUB}" },`, '')
        .replace(
          `\n    "/work/orca": { "mcpServers": { "db": { "command": "pg-mcp", "args": [] } }, "disabledMcpServers": ["db"] },`,
          `\n    "/work/orca": { "mcpServers": { }, "disabledMcpServers": ["db"] },`
        )
        .replace(
          `\n    "/work/docs": { "mcpServers": { "db": { "command": "pg-mcp", "args": [] } } },`,
          `\n    "/work/docs": { "mcpServers": { } },`
        )
    )
    expect(read('.codex/config.toml')).toBe(
      `# keep me\nmodel = "o3"\n\n# about linear\n[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n`
    )
    expect(read('.codex/config.toml.bak')).toBe(CODEX_TOML)
    expect(read('.gemini/settings.json')).toBe(gemini)
    expect(read('orca-data/claude-profiles/same/home/.claude.json')).not.toContain('github')
    expect(read('orca-data/claude-profiles/edited/home/.claude.json')).toContain('github')
  })

  it('keeps an agent’s copy when Orca stops reaching that agent while Move adds the server', async () => {
    const reached = new Set(['cursor'])
    const host: AgentMcpImportHost = {
      context: context(),
      userDataPath: join(home, 'orca-data'),
      workspaceFor: async () => () => null,
      isOrcaProject: () => false,
      listReaches: async () => (agent) => reached.has(agent)
    }
    const cursor = read('.cursor/mcp.json')
    const row = (await listAgentMcpServers(host)).find((found) => found.name === 'cur')!
    expect(row.removesFrom).toEqual(['cursor'])

    // The user withdraws Orca from Cursor's file while the add is saving.
    await moveAgentMcpServer(host, row.key, async () => reached.delete('cursor'))

    expect(read('.cursor/mcp.json')).toBe(cursor)
  })

  it('redacts credentials in discovered and previewed MCP server details', async () => {
    const remoteSecretUrl = 'https://server.smithery.ai/@owner/mcp?api_key=made-up&profile=prod'
    write(
      '.cursor/mcp.json',
      JSON.stringify({
        mcpServers: {
          remote: { url: remoteSecretUrl },
          cli: {
            command: 'npx',
            args: ['acme-mcp', '--api-key', 'made-up', '--header', 'Authorization: Bearer made-up']
          },
          plain: { url: 'https://mcp.notion.com/mcp' }
        }
      })
    )
    const host: AgentMcpImportHost = {
      context: context(),
      userDataPath: join(home, 'orca-data'),
      workspaceFor: async () => () => null,
      isOrcaProject: () => false,
      listReaches: async () => () => true
    }
    const rows = await listAgentMcpServers(host)
    const remote = rows.find((found) => found.name === 'remote')!
    const cli = rows.find((found) => found.name === 'cli')!
    const plain = rows.find((found) => found.name === 'plain')!
    expect(remote.detail).not.toContain('made-up')
    expect(new URL(remote.detail).hostname).toBe('server.smithery.ai')
    expect(cli.detail).not.toContain('made-up')
    expect(cli.detail).toBe('npx acme-mcp --api-key [redacted] --header Authorization: [redacted]')
    expect(plain.detail).toBe('https://mcp.notion.com/mcp')

    // Moving the server still passes the unredacted definition to Orca.
    const moved: unknown[] = []
    await moveAgentMcpServer(host, remote.key, async (server) => moved.push(server))
    expect(moved).toEqual([{ name: 'remote', url: remoteSecretUrl }])

    const previewed = previewMcpServersPaste(
      [remoteSecretUrl, 'npx acme-mcp --token=made-up', 'https://mcp.notion.com/mcp'].join('\n'),
      ['smithery']
    )
    expect(previewed.map((entry) => entry.name)).toEqual(['smithery-2', 'acme', 'notion'])
    expect(previewed[0]!.detail).not.toContain('made-up')
    expect(new URL(previewed[0]!.detail).hostname).toBe('server.smithery.ai')
    expect(previewed[1]!.detail).toBe('npx acme-mcp --token=[redacted]')
    expect(previewed[2]!.detail).toBe('https://mcp.notion.com/mcp')
  })

  it('refuses a file whose entry changed since it was listed', async () => {
    const found = await discoverAgentMcpServers(context(), () => false)
    const github = found.find((row) => row.server.name === 'github')!
    write('.codex/config.toml', CODEX_TOML.replace(GITHUB, 'https://other.dev/mcp'))
    const codex = github.sources.filter((source) => source.agent === 'codex')
    await expect(
      removeAgentMcpServerEntries(codex, agentMcpServerMergeKey('github', github.server))
    ).rejects.toThrow(AgentMcpConfigEditError)
    expect(read('.codex/config.toml')).toContain('https://other.dev/mcp')
  })
})
