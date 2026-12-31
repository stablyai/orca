import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentMcpConfigLocations } from './agent-mcp-config-locations'
import { readAgentMcpServers } from './agent-mcp-config-read'
import {
  listAgentMcpServers,
  moveAgentMcpServer,
  type AgentMcpImportHost
} from './agent-mcp-import'
import { removeTomlMcpServerListEntries } from './toml-mcp-server-list-removal'

let home: string
const context = (env: NodeJS.ProcessEnv = {}) => ({
  homeDir: home,
  env,
  platform: 'darwin' as const
})
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true })
  writeFileSync(join(home, path), text)
}
const read = (path: string) => readFileSync(join(home, path), 'utf8')

const VIBE_TOML = `active_model = "devstral"

# the files server
[[mcp_servers]]
name = "files"
transport = "stdio"
command = ["npx", "-y"]
args = [
  "@mcp/files",
]

[mcp_servers.env]
ROOT = "/tmp"

[[mcp_servers]]
name = "linear"
transport = "streamable-http"
url = "https://mcp.linear.app/mcp"
auth = { type = "static", headers = { "X-Team" = "core" } }

[[mcp_servers]]
name = "keyed"
transport = "http"
url = "https://keyed.dev/mcp"
api_key_env = "KEYED_TOKEN"

[[mcp_servers]]
name = "shell-line"
transport = "stdio"
command = "uvx shell-mcp"
disabled = true

[tools.bash]
permission = "ask"
`

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-mcp-vibe-'))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

describe('Mistral Vibe MCP config', () => {
  it('reads ~/.vibe/config.toml, or VIBE_HOME’s, and a project’s .vibe/config.toml', async () => {
    const paths = async (env?: NodeJS.ProcessEnv) =>
      (await agentMcpConfigLocations('mistral-vibe', context(env), '/work/app')).map((location) => [
        location.scope,
        location.path,
        location.format
      ])
    expect(await paths()).toEqual([
      ['user', join(home, '.vibe', 'config.toml'), 'toml'],
      ['project', join('/work/app', '.vibe', 'config.toml'), 'toml']
    ])
    expect((await paths({ VIBE_HOME: '~/vibe-home' }))[0]?.[1]).toBe(
      join(home, 'vibe-home', 'config.toml')
    )
  })

  it('reads the [[mcp_servers]] entries Orca can run as Vibe does, keyed by name', async () => {
    write('.vibe/config.toml', VIBE_TOML)
    const servers = await readAgentMcpServers('mistral-vibe', context())
    expect(
      servers.map(({ configName, server, disabled, source }) => ({
        configName,
        server,
        disabled,
        keyPath: source.keyPath
      }))
    ).toEqual([
      {
        configName: 'files',
        server: {
          name: 'files',
          command: 'npx',
          args: ['-y', '@mcp/files'],
          env: { ROOT: '/tmp' }
        },
        disabled: false,
        keyPath: ['mcp_servers', 'files']
      },
      {
        configName: 'linear',
        server: {
          name: 'linear',
          url: 'https://mcp.linear.app/mcp',
          headers: { 'X-Team': 'core' }
        },
        disabled: false,
        keyPath: ['mcp_servers', 'linear']
      }
    ])
  })

  it('moves a server out of Vibe’s file, taking its sub-tables and keeping every other byte', async () => {
    write('.vibe/config.toml', VIBE_TOML)
    const host: AgentMcpImportHost = {
      context: context(),
      userDataPath: join(home, 'orca-data'),
      workspaceFor: async () => () => null,
      isOrcaProject: () => false,
      listReaches: async () => () => true
    }
    const rows = await listAgentMcpServers(host)
    const files = rows.find((row) => row.name === 'files')!
    expect(files).toMatchObject({ agents: ['mistral-vibe'], removesFrom: ['mistral-vibe'] })
    await moveAgentMcpServer(host, files.key, async () => undefined)
    // As with Codex's tables, a comment above the removed entry stays.
    expect(read('.vibe/config.toml')).toBe(
      VIBE_TOML.replace(
        '[[mcp_servers]]\nname = "files"\ntransport = "stdio"\ncommand = ["npx", "-y"]\nargs = [\n  "@mcp/files",\n]\n\n[mcp_servers.env]\nROOT = "/tmp"\n',
        ''
      )
    )
  })
})

describe('removeTomlMcpServerListEntries', () => {
  const remove = (text: string, ...names: string[]) =>
    removeTomlMcpServerListEntries(text, 'mcp_servers', new Set(names))

  it('removes the last entries and leaves the rest of the file', () => {
    const text =
      'a = 1\n\n[[mcp_servers]]\nname = "x"\nurl = "u"\n\n[[mcp_servers]]\nname = "y"\nurl = "v"\n'
    expect(remove(text, 'x', 'y')).toBe('a = 1\n')
    expect(remove(text, 'y')).toBe('a = 1\n\n[[mcp_servers]]\nname = "x"\nurl = "u"\n')
  })

  it('refuses a list written inline or as named tables', () => {
    expect(remove('mcp_servers = [{ name = "x", url = "u" }]\n', 'x')).toBeNull()
    expect(remove('[mcp_servers.x]\nurl = "u"\n', 'x')).toBeNull()
  })
})
