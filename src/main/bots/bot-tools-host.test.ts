import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  botToolNameTaken,
  inheritedTools,
  takenAgentToolNames,
  type BotToolsHome
} from './bot-tools-host'

describe('inherited tools and name checks across agent configs', () => {
  let root: string
  let folder: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bot-tools-host-'))
    folder = join(root, 'bot')
    mkdirSync(folder)
    // Isolate from the developer's own machine configs.
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('XDG_CONFIG_HOME', join(root, 'orca-env-xdg'))
    vi.stubEnv('OPENCODE_CONFIG_DIR', join(root, 'orca-env-config'))
    vi.stubEnv('OPENCODE_CONFIG', '')
    vi.stubEnv('OPENCODE_CONFIG_CONTENT', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  function writeJson(path: string, value: unknown): string {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(value))
    return path
  }

  const openCodeHome = (
    env?: Record<string, string>,
    agent: 'opencode' | 'opencode2' = 'opencode'
  ): BotToolsHome => ({
    botId: 'bot-1',
    folder,
    signInFolder: join(root, 'sign-in'),
    otherBotFolders: [],
    agent,
    ...(env ? { env } : {})
  })

  const claudeHome = (accountHome: string): BotToolsHome => ({
    botId: 'bot-1',
    folder,
    signInFolder: join(root, 'sign-in'),
    otherBotFolders: [],
    agent: 'claude',
    command: 'claude',
    prefixArgs: [],
    env: { CLAUDE_CONFIG_DIR: accountHome },
    accountHome
  })

  const codexHome = (accountHome: string): BotToolsHome => ({
    botId: 'bot-1',
    folder,
    signInFolder: join(root, 'sign-in'),
    otherBotFolders: [],
    agent: 'codex',
    command: 'codex',
    prefixArgs: [],
    env: {},
    accountHome
  })

  const remote = { type: 'remote', url: 'https://mcp.example.com/mcp' }

  it('merges OpenCode 1 configs in precedence order, resolving relative paths against the bot folder', async () => {
    const xdg = join(root, 'xdg')
    // Global config.json (lowest) + opencode.json
    writeJson(join(xdg, 'opencode', 'config.json'), {
      mcp: {
        base: remote,
        notes: { ...remote, enabled: false },
        wiki: { ...remote, enabled: false }
      }
    })
    // Relative OPENCODE_CONFIG disables `base` and enables `custom`
    writeJson(join(folder, 'rel-config.json'), {
      mcp: {
        base: { ...remote, enabled: false },
        custom: remote
      }
    })
    // Project files in bot folder: opencode.jsonc wins over opencode.json in OpenCode 1.18+
    writeJson(join(folder, 'opencode.json'), {
      mcp: { docs: remote, projectOverride: { ...remote, enabled: false } }
    })
    writeJson(join(folder, 'opencode.jsonc'), {
      mcp: { projectOverride: { ...remote, enabled: true } }
    })
    writeJson(join(folder, '.orca', 'bot-tools.json'), {
      servers: [{ name: 'own', url: 'https://own.example.com/mcp' }]
    })
    // Relative OPENCODE_CONFIG_DIR read beside global in OpenCode 1
    writeJson(join(root, 'shared-oc', 'opencode.json'), { mcp: { dirTool: remote } })
    // Inline OPENCODE_CONFIG_CONTENT: deep-merges `notes` without `enabled` (stays off), turns `wiki` on
    const inline = {
      mcp: {
        notes: { type: 'remote', url: 'https://notes.example.com/mcp' },
        wiki: { enabled: true },
        inlineTool: remote
      }
    }
    const env = {
      XDG_CONFIG_HOME: xdg,
      OPENCODE_CONFIG: './rel-config.json',
      OPENCODE_CONFIG_DIR: '../shared-oc',
      OPENCODE_CONFIG_CONTENT: JSON.stringify(inline)
    }

    expect(await inheritedTools(openCodeHome(env))).toEqual([
      { name: 'wiki' },
      { name: 'custom' },
      { name: 'docs' },
      { name: 'projectOverride' },
      { name: 'dirTool' },
      { name: 'inlineTool' }
    ])
    expect((await botToolNameTaken(openCodeHome(env), 'inlineTool'))?.data.botFailure).toEqual({
      code: 'toolNameTakenByAgent',
      params: { agent: 'OpenCode', name: 'inlineTool' }
    })
    expect(await botToolNameTaken(openCodeHome(env), 'notes')).toBeNull()
    expect(await botToolNameTaken(openCodeHome(env), 'base')).toBeNull()
  })

  it('follows OpenCode 2 replacement semantics and evaluates bridge ownership on the effective entry', async () => {
    const xdg = join(root, 'xdg')
    writeJson(join(xdg, 'opencode', 'opencode.json'), { mcp: { servers: { globalOnly: remote } } })
    const customDir = join(root, 'custom-v2')
    writeJson(join(customDir, 'opencode.json'), {
      mcp: {
        servers: {
          notes: { ...remote, disabled: true },
          'bridge-replaced': {
            type: 'local',
            command: ['orca', 'mcp', 'connect', 'bridge-replaced']
          },
          'bridge-kept': {
            type: 'local',
            command: ['orca', 'mcp', 'connect', 'bridge-kept']
          }
        }
      }
    })
    // Inline replaces `notes` whole (clears disabled) and replaces `bridge-replaced` with a user server
    const inline = {
      mcp: {
        servers: {
          notes: remote,
          'bridge-replaced': remote
        }
      }
    }
    const env = {
      XDG_CONFIG_HOME: xdg,
      OPENCODE_CONFIG_DIR: customDir,
      OPENCODE_CONFIG_CONTENT: JSON.stringify(inline)
    }

    expect(await inheritedTools(openCodeHome(env, 'opencode2'))).toEqual([
      { name: 'notes' },
      { name: 'bridge-replaced' }
    ])
    expect(
      (await botToolNameTaken(openCodeHome(env, 'opencode2'), 'bridge-replaced'))?.data.botFailure
        .code
    ).toBe('toolNameTakenByAgent')
    // An active Orca bridge entry is hidden from inheritedTools, but still loaded so its name stays taken.
    expect(
      (await botToolNameTaken(openCodeHome(env, 'opencode2'), 'bridge-kept'))?.data.botFailure.code
    ).toBe('toolNameTakenByAgent')
  })

  it('omits folder-disabled Claude servers from inherited tools while keeping Claude-known names reserved', async () => {
    const configDir = join(root, 'claude')
    writeJson(join(configDir, '.claude.json'), {
      mcpServers: {
        linear: { type: 'http', url: 'https://mcp.linear.app/mcp' },
        // Claude ignores entry-level disabled/enabled flags and still starts these servers.
        withDisabledFlag: { type: 'http', url: 'https://a.example.com/mcp', disabled: true },
        withEnabledFalse: { command: 'off-mcp', enabled: false },
        folderOff: { type: 'http', url: 'https://folder.example.com/mcp' },
        orcaBridge: { command: 'orca', args: ['mcp', 'connect', 'x'] }
      },
      projects: {
        [folder]: {
          mcpServers: { localOn: { command: 'local-mcp' } },
          disabledMcpServers: ['folderOff', 'disabledOnly']
        }
      }
    })

    const home = claudeHome(configDir)
    expect(await inheritedTools(home)).toEqual([
      { name: 'linear' },
      { name: 'withDisabledFlag' },
      { name: 'withEnabledFalse' },
      { name: 'localOn' }
    ])
    // Claude's disabledMcpServers disables by name (including dynamic launch servers), so reserve it.
    expect((await botToolNameTaken(home, 'folderOff'))?.data.botFailure).toEqual({
      code: 'toolNameTakenByAgent',
      params: { agent: 'Claude Code', name: 'folderOff' }
    })
    expect((await botToolNameTaken(home, 'disabledOnly'))?.data.botFailure.code).toBe(
      'toolNameTakenByAgent'
    )
    expect((await botToolNameTaken(home, 'withDisabledFlag'))?.data.botFailure.code).toBe(
      'toolNameTakenByAgent'
    )
    expect((await botToolNameTaken(home, 'orcaBridge'))?.data.botFailure.code).toBe(
      'toolNameTakenByAgent'
    )
  })

  it('omits disabled Codex servers from inherited tools while keeping their names reserved', async () => {
    const accountHome = join(root, 'codex')
    mkdirSync(accountHome)
    writeFileSync(
      join(accountHome, 'config.toml'),
      [
        '[mcp_servers.linear]',
        'url = "https://mcp.linear.app/mcp"',
        '',
        '[mcp_servers.notes]',
        'command = "notes-mcp"',
        'enabled = false',
        ''
      ].join('\n')
    )

    const home = codexHome(accountHome)
    expect(await inheritedTools(home)).toEqual([{ name: 'linear' }])
    expect(await takenAgentToolNames(home)).toEqual(new Set(['linear', 'notes']))
    expect((await botToolNameTaken(home, 'notes'))?.data.botFailure).toEqual({
      code: 'toolNameTakenByAgent',
      params: { agent: 'Codex', name: 'notes' }
    })
  })
})
