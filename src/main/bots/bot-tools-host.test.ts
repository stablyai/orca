import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { botToolNameTaken, inheritedTools, type BotToolsHome } from './bot-tools-host'

describe('inherited tools: the servers the owner keeps on in their agent config', () => {
  let root: string
  let folder: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bot-tools-host-'))
    folder = join(root, 'bot')
    mkdirSync(folder)
    // Orca's own environment never reaches the owner's real OpenCode config.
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

  const home = (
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

  /** The global config folder under `XDG_CONFIG_HOME`, holding `config`. */
  function globalConfig(config: unknown): string {
    const xdg = join(root, 'xdg')
    writeJson(join(xdg, 'opencode', 'opencode.json'), config)
    return xdg
  }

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

  function openCodeConfig(mcp: Record<string, unknown>): void {
    const dir = join(root, 'opencode')
    writeJson(join(dir, 'opencode.json'), { mcp })
    vi.stubEnv('OPENCODE_CONFIG_DIR', dir)
  }

  function codexConfig(lines: string[]): string {
    const dir = join(root, 'codex')
    mkdirSync(dir)
    writeFileSync(join(dir, 'config.toml'), [...lines, ''].join('\n'))
    return dir
  }

  const remote = { type: 'remote', url: 'https://mcp.example.com/mcp' }

  it("lists an OpenCode bot's enabled servers and leaves out a disabled one", async () => {
    openCodeConfig({
      linear: { type: 'remote', url: 'https://mcp.linear.app/mcp' },
      notes: { type: 'local', command: ['notes-mcp'], enabled: false }
    })

    expect(await inheritedTools(home())).toEqual([{ name: 'linear' }])
  })

  it('refuses an own tool named like an enabled OpenCode server, not like a disabled one', async () => {
    openCodeConfig({
      linear: { type: 'remote', url: 'https://mcp.linear.app/mcp' },
      notes: { type: 'local', command: ['notes-mcp'], enabled: false }
    })

    const taken = await botToolNameTaken(home(), 'linear')
    expect(taken?.data.botFailure).toEqual({
      code: 'toolNameTakenByAgent',
      params: { agent: 'OpenCode', name: 'linear' }
    })
    expect(await botToolNameTaken(home(), 'notes')).toBeNull()
  })

  it('reads the config of the environment its OpenCode chats launch with, not Orca’s own', async () => {
    openCodeConfig({ orcaOnly: remote })
    const accountDir = join(root, 'account-config')
    writeJson(join(accountDir, 'opencode.json'), { mcp: { linear: remote } })

    expect(await inheritedTools(home({ OPENCODE_CONFIG_DIR: accountDir }))).toEqual([
      { name: 'linear' }
    ])
  })

  it("adds the bot folder's project config and the inline config, never the bot's own tools", async () => {
    const xdg = globalConfig({ mcp: { linear: remote } })
    writeJson(join(folder, 'opencode.json'), { mcp: { docs: remote } })
    writeJson(join(folder, '.orca', 'bot-tools.json'), {
      servers: [{ name: 'own', url: 'https://own.example.com/mcp' }]
    })
    const env = {
      XDG_CONFIG_HOME: xdg,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ mcp: { inline: remote } })
    }

    expect(await inheritedTools(home(env))).toEqual([
      { name: 'linear' },
      { name: 'docs' },
      { name: 'inline' }
    ])
    expect((await botToolNameTaken(home(env), 'inline'))?.data.botFailure.code).toBe(
      'toolNameTakenByAgent'
    )
  })

  it('takes the last file to name a server, as OpenCode does', async () => {
    const xdg = globalConfig({ mcp: { notes: remote, wiki: { ...remote, enabled: false } } })
    const custom = writeJson(join(root, 'custom.json'), {
      mcp: { notes: { ...remote, enabled: false }, wiki: { ...remote, enabled: true } }
    })
    const env = { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG: custom }

    expect(await inheritedTools(home(env))).toEqual([{ name: 'wiki' }])
    expect(await botToolNameTaken(home(env), 'notes')).toBeNull()
  })

  it('reads the global folder beside OPENCODE_CONFIG_DIR on OpenCode 1, instead of it on 2', async () => {
    const xdg = globalConfig({ mcp: { linear: remote } })
    const custom = join(root, 'custom-config')
    writeJson(join(custom, 'opencode.json'), { mcp: { docs: remote } })
    const env = { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_DIR: custom }

    expect(await inheritedTools(home(env))).toEqual([{ name: 'linear' }, { name: 'docs' }])
    expect(await inheritedTools(home(env, 'opencode2'))).toEqual([{ name: 'docs' }])
  })

  it('keeps an OpenCode 1 server off until a later file switches it on, as its deep merge does', async () => {
    const xdg = globalConfig({
      mcp: { notes: { ...remote, enabled: false }, wiki: { ...remote, enabled: false } }
    })
    const inline = {
      mcp: { notes: { url: 'https://notes.example.com/mcp' }, wiki: { enabled: true } }
    }
    const env = { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_CONTENT: JSON.stringify(inline) }

    expect(await inheritedTools(home(env))).toEqual([{ name: 'wiki' }])
    expect(await botToolNameTaken(home(env), 'notes')).toBeNull()
  })

  it('lets a later OpenCode 2 entry replace a switched-off one whole', async () => {
    const xdg = globalConfig({ mcp: { servers: { notes: { ...remote, disabled: true } } } })
    const inline = { mcp: { servers: { notes: remote } } }
    const env = { XDG_CONFIG_HOME: xdg, OPENCODE_CONFIG_CONTENT: JSON.stringify(inline) }

    expect(await inheritedTools(home(env, 'opencode2'))).toEqual([{ name: 'notes' }])
  })

  it("leaves out a Codex server with enabled = false from the account's config.toml", async () => {
    const accountHome = codexConfig([
      '[mcp_servers.linear]',
      'url = "https://mcp.linear.app/mcp"',
      '',
      '[mcp_servers.notes]',
      'command = "notes-mcp"',
      'enabled = false'
    ])

    expect(await inheritedTools(codexHome(accountHome))).toEqual([{ name: 'linear' }])
  })

  it("keeps a switched-off Codex server's name taken: Codex merges a bot tool into it", async () => {
    const accountHome = codexConfig([
      '[mcp_servers.notes]',
      'command = "notes-mcp"',
      'enabled = false'
    ])

    const taken = await botToolNameTaken(codexHome(accountHome), 'notes')
    expect(taken?.data.botFailure).toEqual({
      code: 'toolNameTakenByAgent',
      params: { agent: 'Codex', name: 'notes' }
    })
  })
})
