import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { botToolNameTaken, inheritedTools, type BotToolsHome } from './bot-tools-host'

describe('inherited tools: the servers the owner keeps on in their agent config', () => {
  let root: string
  let folder: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'bot-tools-host-'))
    folder = join(root, 'bot')
    mkdirSync(folder)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  const home = (agent: 'opencode'): BotToolsHome => ({
    botId: 'bot-1',
    folder,
    signInFolder: join(root, 'sign-in'),
    otherBotFolders: [],
    agent
  })

  function openCodeConfig(mcp: Record<string, unknown>): void {
    const dir = join(root, 'opencode')
    mkdirSync(dir)
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ mcp }))
    vi.stubEnv('OPENCODE_CONFIG_DIR', dir)
    vi.stubEnv('OPENCODE_CONFIG', '')
  }

  it("lists an OpenCode bot's enabled servers and leaves out a disabled one", async () => {
    openCodeConfig({
      linear: { type: 'remote', url: 'https://mcp.linear.app/mcp' },
      notes: { type: 'local', command: ['notes-mcp'], enabled: false }
    })

    expect(await inheritedTools(home('opencode'))).toEqual([{ name: 'linear' }])
  })

  it('refuses an own tool named like an enabled OpenCode server, not like a disabled one', async () => {
    openCodeConfig({
      linear: { type: 'remote', url: 'https://mcp.linear.app/mcp' },
      notes: { type: 'local', command: ['notes-mcp'], enabled: false }
    })

    const taken = await botToolNameTaken(home('opencode'), 'linear')
    expect(taken?.data.botFailure).toEqual({
      code: 'toolNameTakenByAgent',
      params: { agent: 'OpenCode', name: 'linear' }
    })
    expect(await botToolNameTaken(home('opencode'), 'notes')).toBeNull()
  })

  it("leaves out a Codex server with enabled = false from the account's config.toml", async () => {
    const codexHome = join(root, 'codex')
    mkdirSync(codexHome)
    writeFileSync(
      join(codexHome, 'config.toml'),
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
    const codex: BotToolsHome = {
      botId: 'bot-1',
      folder,
      signInFolder: join(root, 'sign-in'),
      otherBotFolders: [],
      agent: 'codex',
      command: 'codex',
      prefixArgs: [],
      env: {},
      accountHome: codexHome
    }

    expect(await inheritedTools(codex)).toEqual([{ name: 'linear' }])
  })
})
