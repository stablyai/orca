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
    const homeDir = join(root, 'home')
    vi.stubEnv('HOME', homeDir)
    vi.stubEnv('USERPROFILE', homeDir)
    vi.stubEnv('XDG_CONFIG_HOME', join(root, 'orca-env-xdg'))
    vi.stubEnv('OPENCODE_CONFIG_DIR', join(root, 'orca-env-config'))
    vi.stubEnv('OPENCODE_CONFIG', '')
    vi.stubEnv('OPENCODE_CONFIG_CONTENT', '')
    vi.stubEnv('OPENCODE_TEST_MANAGED_CONFIG_DIR', join(root, 'managed'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  const writeJson = (path: string, value: unknown): string => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(value))
    return path
  }

  const base = () => ({
    botId: 'bot-1',
    folder,
    signInFolder: join(root, 'sign-in'),
    otherBotFolders: []
  })
  const openCodeHome = (
    env?: Record<string, string>,
    agent: 'opencode' | 'opencode2' = 'opencode',
    openCodeRelease?: 1 | 2
  ): BotToolsHome => ({
    ...base(),
    agent,
    env: { OPENCODE_TEST_MANAGED_CONFIG_DIR: join(root, 'managed'), ...env },
    openCodeRelease
  })
  const cliHome = (agent: 'claude' | 'codex', accountHome: string): BotToolsHome => ({
    ...base(),
    agent,
    command: agent,
    prefixArgs: [],
    env: agent === 'claude' ? { CLAUDE_CONFIG_DIR: accountHome } : {},
    accountHome
  })

  const remote = { type: 'remote', url: 'https://mcp.example.com/mcp' }
  const off = { ...remote, enabled: false }
  const names = (list: { name: string }[]) => list.map((item) => item.name)
  const taken = (home: BotToolsHome, name: string) =>
    botToolNameTaken(home, name).then((err) => err?.data.botFailure ?? null)

  it('merges OpenCode 1 configs in precedence order with relative paths and deep-merge switches', async () => {
    const xdg = join(root, 'xdg')
    writeJson(join(xdg, 'opencode', 'config.json'), {
      mcp: { base: remote, notes: off, wiki: off }
    })
    writeJson(join(folder, 'rel-config.json'), { mcp: { base: off, custom: remote } })
    writeJson(join(folder, 'opencode.json'), { mcp: { docs: remote, projectOverride: off } })
    writeJson(join(folder, 'opencode.jsonc'), {
      mcp: { projectOverride: { ...remote, enabled: true } }
    })
    writeJson(join(folder, '.orca', 'bot-tools.json'), {
      servers: [{ name: 'own', url: 'https://own.example.com/mcp' }]
    })
    writeJson(join(root, 'shared-oc', 'opencode.json'), { mcp: { dirTool: remote } })
    writeJson(join(root, 'managed', 'opencode.json'), {
      mcp: { inlineBlocked: off, managedTool: remote }
    })
    const env = {
      XDG_CONFIG_HOME: xdg,
      OPENCODE_CONFIG: './rel-config.json',
      OPENCODE_CONFIG_DIR: '../shared-oc',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        mcp: {
          notes: { type: 'remote', url: 'https://notes.example.com/mcp' },
          wiki: { enabled: true },
          inlineTool: remote,
          inlineBlocked: remote
        }
      })
    }

    expect(names(await inheritedTools(openCodeHome(env)))).toEqual([
      'wiki',
      'custom',
      'docs',
      'projectOverride',
      'dirTool',
      'inlineTool',
      'managedTool'
    ])
    expect(await taken(openCodeHome(env), 'inlineTool')).toEqual({
      code: 'toolNameTakenByAgent',
      params: { agent: 'OpenCode', name: 'inlineTool' }
    })
    expect([
      await taken(openCodeHome(env), 'notes'),
      await taken(openCodeHome(env), 'base')
    ]).toEqual([null, null])
  })

  it('follows OpenCode 2 replacement semantics, bridge ownership, and resolved release 2 on opencode', async () => {
    const xdg = join(root, 'xdg')
    writeJson(join(xdg, 'opencode', 'opencode.json'), { mcp: { servers: { globalOnly: remote } } })
    const customDir = join(root, 'custom-v2')
    const bridge = (name: string) => ({ type: 'local', command: ['orca', 'mcp', 'connect', name] })
    writeJson(join(customDir, 'opencode.json'), {
      mcp: {
        servers: {
          notes: { ...remote, disabled: true },
          'bridge-replaced': bridge('bridge-replaced'),
          'bridge-kept': bridge('bridge-kept')
        }
      }
    })
    const env = {
      XDG_CONFIG_HOME: xdg,
      OPENCODE_CONFIG_DIR: customDir,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        mcp: { servers: { notes: remote, 'bridge-replaced': remote } }
      })
    }

    const v2 = openCodeHome(env, 'opencode2')
    expect(names(await inheritedTools(v2))).toEqual(['notes', 'bridge-replaced'])
    expect(names(await inheritedTools(openCodeHome(env, 'opencode', 2)))).toEqual([
      'notes',
      'bridge-replaced'
    ])
    for (const name of ['bridge-replaced', 'bridge-kept']) {
      expect((await botToolNameTaken(v2, name))?.data.botFailure.code).toBe('toolNameTakenByAgent')
    }
  })

  it('walks ancestor configs, honors OPENCODE_DISABLE_PROJECT_CONFIG, and keeps global before project on duplicate OPENCODE_CONFIG_DIR', async () => {
    const xdg = join(root, 'xdg')
    const globalDir = join(xdg, 'opencode')
    writeJson(join(globalDir, 'opencode.json'), {
      mcp: { shared: remote, reloaded: { ...remote, enabled: true } }
    })
    mkdirSync(join(root, '.git'))
    writeJson(join(root, 'opencode.json'), { mcp: { ancestorTool: remote, childOff: remote } })
    const childFile = writeJson(join(folder, 'opencode.json'), {
      mcp: {
        childOff: { ...remote, enabled: false },
        reloaded: { ...remote, enabled: false }
      }
    })
    writeJson(join(folder, '.opencode', 'opencode.json'), {
      mcp: { shared: { ...remote, enabled: false }, dotWin: { ...remote, enabled: false } }
    })
    writeJson(join(root, '.opencode', 'opencode.json'), {
      mcp: { dotWin: { ...remote, enabled: true } }
    })
    const env = { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG: childFile, OPENCODE_CONFIG_DIR: globalDir }

    expect(names(await inheritedTools(openCodeHome(env)))).toEqual([
      'reloaded',
      'ancestorTool',
      'dotWin'
    ])
    expect(
      names(await inheritedTools(openCodeHome({ ...env, OPENCODE_DISABLE_PROJECT_CONFIG: '1' })))
    ).toEqual(['shared', 'reloaded'])
  })

  it('omits folder-disabled Claude servers from inherited tools while keeping Claude-known names reserved', async () => {
    const configDir = join(root, 'claude')
    writeJson(join(configDir, '.claude.json'), {
      mcpServers: {
        linear: { type: 'http', url: 'https://mcp.linear.app/mcp' },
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

    const home = cliHome('claude', configDir)
    expect(names(await inheritedTools(home))).toEqual([
      'linear',
      'withDisabledFlag',
      'withEnabledFalse',
      'localOn'
    ])
    expect(await taken(home, 'folderOff')).toEqual({
      code: 'toolNameTakenByAgent',
      params: { agent: 'Claude Code', name: 'folderOff' }
    })
    for (const reserved of ['disabledOnly', 'withDisabledFlag', 'orcaBridge']) {
      expect((await taken(home, reserved))?.code).toBe('toolNameTakenByAgent')
    }
  })

  it('omits disabled Codex servers from inherited tools while keeping their names reserved', async () => {
    const accountHome = join(root, 'codex')
    mkdirSync(accountHome)
    writeFileSync(
      join(accountHome, 'config.toml'),
      '[mcp_servers.linear]\nurl = "https://mcp.linear.app/mcp"\n\n[mcp_servers.notes]\ncommand = "notes-mcp"\nenabled = false\n'
    )

    const home = cliHome('codex', accountHome)
    expect(names(await inheritedTools(home))).toEqual(['linear'])
    expect(await takenAgentToolNames(home)).toEqual(new Set(['linear', 'notes']))
    expect(await taken(home, 'notes')).toEqual({
      code: 'toolNameTakenByAgent',
      params: { agent: 'Codex', name: 'notes' }
    })
  })
})
