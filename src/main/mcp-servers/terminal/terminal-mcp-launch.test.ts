import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { changeBotToolEntries } from '../../bots/bot-tools-file'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { ClaudeAgentTeamsService } from '../../runtime/terminal/agent-teams/claude-agent-teams-service'
import type { AgentTeamsTerminalApi } from '../../runtime/terminal/agent-teams/claude-agent-teams-types'
import { withTerminalMcpServers, type TerminalMcpLaunchInput } from './terminal-mcp-launch'

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const TOKEN = 'relay-token-4f1c'
const SECRET = 'postgres://app:hunter2@db/prod'
const relay = { grant: async () => ({ origin: 'http://127.0.0.1:4100', token: TOKEN }) }
let launcher = ''
let isolatedClaudeDir = ''

beforeEach(() => {
  const userData = tempDir('mcp-terminal-user-data-')
  isolatedClaudeDir = tempDir('mcp-terminal-claude-')
  launcher = join(tempDir('mcp-terminal-cli-'), 'orca')
  writeFileSync(launcher, '#!/bin/sh\n')
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => true,
    getCliLauncherPath: () => launcher,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A signed-in URL server (relayed), a command server with a saved secret, and a plain URL server. */
async function hostList(): Promise<string> {
  const folder = tempDir('mcp-host-list-')
  await changeBotToolEntries(folder, () => [
    {
      server: { name: 'keyed', url: 'https://keyed.example.test/mcp', credential: 'cred-keyed-1' },
      extras: { id: 'id-keyed-0001' }
    },
    {
      server: { name: 'pg', command: 'npx', args: ['pg-mcp'], env: { DATABASE_URL: SECRET } },
      extras: { id: 'id-pg-000001' }
    },
    {
      server: { name: 'plain', url: 'https://plain.example.test/mcp' },
      extras: { id: 'id-plain-001' }
    }
  ])
  return folder
}

/** The env a team's teammates start with, for a lead whose terminal had `leadEnv`. */
const teammateEnv = (leadEnv: Record<string, string>): Record<string, string> =>
  new ClaudeAgentTeamsService().createLaunchEnv({
    leaderHandle: 'term_lead',
    baseEnv: leadEnv,
    shimDir: '/shim',
    shimBin: null
  }).env

/** The env a teammate's split pane gets from `team`, as the lead's tmux shim asks for one. */
async function teammateSplitEnv(
  service: ClaudeAgentTeamsService,
  team: { teamId: string; token: string; leaderPane: string }
): Promise<Record<string, string>> {
  let env: Record<string, string> = {}
  const unused = (): never => {
    throw new Error('a split asks for nothing else')
  }
  const api: AgentTeamsTerminalApi = {
    allocateTerminalHandle: () => 'term_teammate',
    splitTerminal: async (_handle, opts) => {
      env = opts.env ?? {}
      return { handle: 'term_teammate', tabId: 'tab', paneRuntimeId: -1, leafId: 'leaf' }
    },
    readTerminal: unused,
    sendTerminal: unused,
    focusTerminal: unused,
    closeTerminal: unused,
    showTerminal: unused
  }
  const reply = await service.handleTmuxCompat(
    { ...team, envPane: team.leaderPane, argv: ['split-window', 'claude'] },
    api
  )
  expect(reply.stderr).toBe('')
  return env
}

const launch = (agent: TuiAgent, command: string): TerminalMcpLaunchInput => ({
  launchAgent: agent,
  command,
  env: {
    PATH: '/usr/bin:/bin',
    CLAUDE_CONFIG_DIR: isolatedClaudeDir,
    OPENCODE_CONFIG_CONTENT: '{"keep":true}'
  },
  envToDelete: ['SOME_KEY', CLAUDE_PROFILE_POINTER_ENV, CLAUDE_USER_CONFIG_DIR_ENV],
  shell: 'posix',
  cwd: undefined,
  worktreeId: 'repo-1::/r',
  connectionId: undefined,
  isFreshLaunch: true,
  codexHome: null
})

function mcpConfigPath(command: string | null | undefined): string {
  const parsed = tokenizeStartupCommand(command ?? '', 'posix')
  const prefix = '--mcp-config='
  const flag = parsed.ok ? parsed.tokens.find((token) => token.startsWith(prefix)) : undefined
  expect(flag).toBeDefined()
  return flag!.slice(prefix.length)
}

describe('the host list in an agent terminal', () => {
  it('gives an Agent Teams lead the config after the args its claude-teams subcommand forwards to claude', async () => {
    const hostFolder = await hostList()
    const input = launch('claude-agent-teams', 'orca claude-teams --foo')
    const { command, pane } = await withTerminalMcpServers(input, { relay, hostFolder })

    const parsed = tokenizeStartupCommand(command!, 'posix')
    const tokens = parsed.ok ? parsed.tokens : []
    expect(tokens.slice(0, 2)).toEqual(['orca', 'claude-teams'])
    expect(tokens[2]).toBe('--foo')
    expect(tokens[3]).toMatch(/^--mcp-config=/)
    expect(command).not.toContain(TOKEN)
    expect(pane?.agent).toBe('claude')
    // Teammates start with the team's env, so the relay env they need is taken from the lead's.
    expect(teammateEnv(input.env)).toMatchObject({
      ORCA_MCP_TOKEN: TOKEN,
      NO_PROXY: expect.stringContaining('127.0.0.1'),
      no_proxy: expect.stringContaining('127.0.0.1')
    })
  })

  it('gives a team made before its lead’s spawn the lead’s relay env, only with the team’s token', async () => {
    const hostFolder = await hostList()
    const service = new ClaudeAgentTeamsService()
    const team = service.createLaunchEnv({
      leaderHandle: 'term_lead',
      baseEnv: { PATH: '/usr/bin:/bin' },
      shimDir: '/shim',
      shimBin: null
    })
    const input = launch('claude', 'claude --teammate-mode auto')
    Object.assign(input.env, team.env)
    await withTerminalMcpServers(input, { relay, hostFolder })
    service.shareLeadMcpRelayEnv(input.env)
    expect(await teammateSplitEnv(service, team)).toMatchObject({
      ORCA_MCP_TOKEN: TOKEN,
      NO_PROXY: expect.any(String)
    })
    // Another team's env, or one that only names this team, adds nothing to it.
    const other = new ClaudeAgentTeamsService()
    const otherTeam = other.createLaunchEnv({
      leaderHandle: 'term_lead',
      baseEnv: {},
      shimDir: '/shim',
      shimBin: null
    })
    other.shareLeadMcpRelayEnv({
      ORCA_AGENT_TEAMS_TEAM_ID: otherTeam.teamId,
      ORCA_AGENT_TEAMS_TOKEN: 'not-the-team-token',
      ORCA_MCP_TOKEN: TOKEN
    })
    expect(await teammateSplitEnv(other, otherTeam)).not.toHaveProperty('ORCA_MCP_TOKEN')
  })

  it('never puts a saved value or the relay token on the command line or in the launch file', async () => {
    const hostFolder = await hostList()
    const input = launch('claude', 'claude --foo')
    const { command } = await withTerminalMcpServers(input, { relay, hostFolder })

    const file = mcpConfigPath(command)
    expect(command).not.toContain(TOKEN)
    expect(command).not.toContain('hunter2')
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600)
    }
    const config = readFileSync(file, 'utf8')
    expect(config).not.toContain(TOKEN)
    expect(config).not.toContain('hunter2')
    expect(JSON.parse(config).mcpServers).toEqual({
      keyed: {
        type: 'http',
        url: 'http://127.0.0.1:4100/mcp-servers/cred-keyed-1/mcp',
        headers: { authorization: 'Bearer ${ORCA_MCP_TOKEN}' }
      },
      pg: {
        type: 'stdio',
        command: launcher,
        args: ['mcp', 'exec', 'id-pg-000001', '--agent', 'claude', '--workspace', 'repo-1::/r'],
        env: { ORCA_USER_DATA_PATH: expect.any(String) }
      },
      plain: { type: 'http', url: 'https://plain.example.test/mcp' }
    })
    // The token rides only in the CLI's env, which neither history nor its config files keep.
    expect(input.env.ORCA_MCP_TOKEN).toBe(TOKEN)
    expect(JSON.stringify(input.env)).not.toContain('hunter2')
  })

  it('gives a Codex terminal the secret-env server through orca mcp exec, never its value', async () => {
    const folder = tempDir('mcp-host-list-')
    await changeBotToolEntries(folder, () => [
      {
        server: { name: 'pg', command: 'npx', args: ['pg-mcp'], env: { DATABASE_URL: SECRET } },
        extras: { id: 'id-pg-000001' }
      }
    ])
    const input = launch('codex', 'codex')
    const { command } = await withTerminalMcpServers(input, { relay, hostFolder: folder })
    const parsed = tokenizeStartupCommand(command!, 'posix')
    const tokens = parsed.ok ? parsed.tokens : []
    expect(tokens).toContain(`mcp_servers.pg.command='${launcher}'`)
    expect(tokens).toContain(
      "mcp_servers.pg.args=['mcp','exec','id-pg-000001','--agent','codex','--workspace','repo-1::/r']"
    )
    expect(command).not.toContain('hunter2')
    expect(JSON.stringify(input.env)).not.toContain('hunter2')
  })

  it('reaches a shared command server through the relay instead of starting its own copy', async () => {
    const folder = tempDir('mcp-host-list-')
    await changeBotToolEntries(folder, () => [
      {
        server: { name: 'pg', command: 'npx', args: ['pg-mcp'], env: { DATABASE_URL: SECRET } },
        extras: { id: 'id-pg-000001', sharedProcess: true }
      }
    ])
    const input = launch('claude', 'claude')
    const { command } = await withTerminalMcpServers(input, { relay, hostFolder: folder })
    const config = readFileSync(mcpConfigPath(command), 'utf8')
    expect(JSON.parse(config).mcpServers).toEqual({
      pg: {
        type: 'http',
        url: 'http://127.0.0.1:4100/mcp-processes/id-pg-000001/mcp',
        headers: { authorization: 'Bearer ${ORCA_MCP_TOKEN}' }
      }
    })
    expect(config).not.toContain('hunter2')
  })

  it('delivers to opencode2 under the v2 mcp.servers schema and adds --standalone when missing', async () => {
    const folder = tempDir('mcp-host-list-')
    await changeBotToolEntries(folder, () => [
      {
        server: { name: 'plain', url: 'https://plain.example.test/mcp' },
        extras: { id: 'id-plain-001' }
      }
    ])
    const input = launch('opencode2', 'opencode2 --model test')
    input.env = {
      PATH: '/usr/bin:/bin',
      ORCA_OPENCODE_PLUGIN_API: 'v2',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        keep: true,
        mcp: { servers: { own: { type: 'remote', url: 'https://own.test/mcp' } } }
      })
    }
    const { command, pane } = await withTerminalMcpServers(input, { relay, hostFolder: folder })
    expect(command).toBe('opencode2 --standalone --model test')
    expect(pane?.agent).toBe('opencode')
    expect(pane?.fingerprint).toEqual(expect.any(String))
    expect(JSON.parse(input.env.OPENCODE_CONFIG_CONTENT)).toEqual({
      keep: true,
      mcp: {
        servers: {
          own: { type: 'remote', url: 'https://own.test/mcp' },
          plain: { type: 'remote', url: 'https://plain.example.test/mcp' }
        }
      }
    })
  })

  it('forwards WSL env keys with /u and ignores host OPENCODE_CONFIG_CONTENT in WSL', async () => {
    const previousInline = process.env.OPENCODE_CONFIG_CONTENT
    process.env.OPENCODE_CONFIG_CONTENT = '{not valid jsonc'
    try {
      const folder = tempDir('mcp-host-list-')
      await changeBotToolEntries(folder, () => [
        {
          server: { name: 'plain', url: 'https://plain.example.test/mcp' },
          extras: { id: 'id-plain-001' }
        }
      ])
      const input: TerminalMcpLaunchInput = {
        ...launch('opencode', 'opencode'),
        env: { PATH: '/usr/bin:/bin' },
        wsl: { distro: 'Ubuntu' }
      }
      const { pane } = await withTerminalMcpServers(input, { relay, hostFolder: folder })
      expect(pane?.fingerprint).toEqual(expect.any(String))
      expect(JSON.parse(input.env.OPENCODE_CONFIG_CONTENT)).toEqual({
        mcp: {
          plain: { type: 'remote', url: 'https://plain.example.test/mcp', enabled: true }
        }
      })
      expect(input.env.WSLENV.split(':')).toContain('OPENCODE_CONFIG_CONTENT/u')
    } finally {
      if (previousInline === undefined) {
        delete process.env.OPENCODE_CONFIG_CONTENT
      } else {
        process.env.OPENCODE_CONFIG_CONTENT = previousInline
      }
    }
  })

  it('reads managed Claude and Codex homes for shadowing even without cwd and records null fingerprint when all are shadowed', async () => {
    const folder = tempDir('mcp-host-list-')
    await changeBotToolEntries(folder, () => [
      {
        server: { name: 'shared', url: 'https://shared.example.test/mcp' },
        extras: { id: 'id-shared-001' }
      }
    ])

    const managedClaude = tempDir('managed-claude-')
    writeFileSync(
      join(managedClaude, '.claude.json'),
      JSON.stringify({ mcpServers: { shared: { type: 'http', url: 'https://own.test/mcp' } } })
    )
    const claudeInput = launch('claude', 'claude --foo')
    claudeInput.env = {
      PATH: '/usr/bin:/bin',
      CLAUDE_CONFIG_DIR: managedClaude,
      [CLAUDE_INJECTED_CONFIG_DIR_ENV]: managedClaude
    }
    const claudeResult = await withTerminalMcpServers(claudeInput, { relay, hostFolder: folder })
    expect(claudeResult.command).toBe('claude --foo')
    expect(claudeResult.pane?.fingerprint).toBeNull()

    const managedCodex = tempDir('managed-codex-')
    writeFileSync(
      join(managedCodex, 'config.toml'),
      '[mcp_servers.shared]\nurl = "https://own.test/mcp"\n'
    )
    const codexInput = launch('codex', 'codex')
    codexInput.codexHome = managedCodex
    codexInput.env = {
      PATH: '/usr/bin:/bin',
      CODEX_HOME: managedCodex,
      ORCA_CODEX_HOME: managedCodex
    }
    const codexResult = await withTerminalMcpServers(codexInput, { relay, hostFolder: folder })
    expect(codexResult.command).toBe('codex')
    expect(codexResult.pane?.fingerprint).toBeNull()
  })

  it('splices MCP servers into subfolder resume commands after their options (#69344)', async () => {
    const hostFolder = await hostList()
    const input = launch('claude', "cd '/work/sub dir' && claude --resume sess-1 -- 'fix it'")
    const { command, pane } = await withTerminalMcpServers(input, { relay, hostFolder })
    const prefix = "cd '/work/sub dir' && "
    expect(command?.startsWith(prefix)).toBe(true)
    const parsed = tokenizeStartupCommand(command?.slice(prefix.length) ?? '', 'posix')
    expect(parsed.ok && parsed.tokens).toEqual([
      'claude',
      '--resume',
      'sess-1',
      expect.stringMatching(/^--mcp-config=.+[/\\]claude-[0-9a-f]+\.json$/),
      '--',
      'fix it'
    ])
    expect(pane?.fingerprint).toEqual(expect.any(String))
    expect(pane?.launchFile).toMatch(/^claude-[0-9a-f]+\.json$/)
  })

  it('keeps the MCP config for a cmd draft with ! and for args the shell expands before --', async () => {
    const hostFolder = await hostList()
    const cases: [AgentStartupShell, string, RegExp][] = [
      [
        'cmd',
        'claude --prefill "Fix the bug!"',
        /^claude --prefill "Fix the bug!" "--mcp-config=[^"]+"$/
      ],
      [
        'powershell',
        "& claude --add-dir $var '--' 'hi'",
        /^& claude '--mcp-config=[^']+' --add-dir \$var '--' 'hi'$/
      ],
      [
        'cmd',
        'claude --add-dir %VAR% -- "hi"',
        /^claude "--mcp-config=[^"]+" --add-dir %VAR% -- "hi"$/
      ]
    ]
    for (const [shell, command, expected] of cases) {
      const input = { ...launch('claude', command), shell }
      expect((await withTerminalMcpServers(input, { relay, hostFolder })).command).toMatch(expected)
    }
    const posixResult = await withTerminalMcpServers(
      { ...launch('claude', "claude --add-dir $HOME -- 'hi'"), shell: 'posix' },
      { relay, hostFolder }
    )
    const posixParsed = tokenizeStartupCommand(posixResult.command ?? '', 'posix')
    expect(posixParsed.ok && posixParsed.tokens).toEqual([
      'claude',
      expect.stringMatching(/^--mcp-config=.+[/\\]claude-[0-9a-f]+\.json$/),
      '--add-dir',
      '$HOME',
      '--',
      'hi'
    ])
  })

  it('clears stale Claude needs-auth cache only for Orca-delivered servers, keeping shadowed and unrelated ones', async () => {
    const hostFolder = await hostList()
    const claudeDir = tempDir('claude-cache-')
    writeFileSync(
      join(claudeDir, '.claude.json'),
      JSON.stringify({ mcpServers: { plain: { type: 'http', url: 'https://own.test/mcp' } } })
    )
    const cacheFile = join(claudeDir, 'mcp-needs-auth-cache.json')
    writeFileSync(
      cacheFile,
      JSON.stringify({
        keyed: { timestamp: 1 },
        plain: { timestamp: 2 },
        unrelated: { timestamp: 3 }
      })
    )
    const input = launch('claude', 'claude')
    input.env = { PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: claudeDir }

    const { command } = await withTerminalMcpServers(input, { relay, hostFolder })
    const parsed = tokenizeStartupCommand(command ?? '', 'posix')
    expect(parsed.ok && parsed.tokens).toEqual([
      'claude',
      expect.stringMatching(/^--mcp-config=.+[/\\]claude-[0-9a-f]+\.json$/)
    ])
    await vi.waitFor(() => {
      expect(JSON.parse(readFileSync(cacheFile, 'utf8'))).toEqual({
        plain: { timestamp: 2 },
        unrelated: { timestamp: 3 }
      })
    })
  })

  it("reads Claude's folder from a resume's folder prefix, not the pane's selected account", async () => {
    const hostFolder = await hostList()
    const cachedFolder = (ownServer?: string): { dir: string; cache: string } => {
      const dir = tempDir('claude-folder-')
      const mcpServers = ownServer
        ? { [ownServer]: { type: 'http', url: 'https://own.test/mcp' } }
        : {}
      writeFileSync(join(dir, '.claude.json'), JSON.stringify({ mcpServers }))
      const cache = join(dir, 'mcp-needs-auth-cache.json')
      writeFileSync(cache, JSON.stringify({ keyed: { timestamp: 1 }, plain: { timestamp: 2 } }))
      return { dir, cache }
    }
    const selected = cachedFolder()
    const pointer = join(tempDir('claude-pointer-'), 'pointer')
    writeFileSync(pointer, selected.dir)
    const resume = async (prefix: string, userDir?: string): Promise<string | undefined> => {
      const input = launch('claude', `cd '/work' && ${prefix} claude '--resume' 's-1'`)
      input.envToDelete = []
      input.env = {
        PATH: '/usr/bin:/bin',
        CLAUDE_CONFIG_DIR: selected.dir,
        [CLAUDE_INJECTED_CONFIG_DIR_ENV]: selected.dir,
        [CLAUDE_PROFILE_POINTER_ENV]: pointer,
        ...(userDir ? { [CLAUDE_USER_CONFIG_DIR_ENV]: userDir } : {})
      }
      return (await withTerminalMcpServers(input, { relay, hostFolder })).command
    }

    // The owning folder's own `plain` wins, so only `keyed` is delivered and forgotten there.
    const owner = cachedFolder('plain')
    const ownerCommand = await resume(`CLAUDE_CONFIG_DIR='${owner.dir}'`)
    const ownerPrefix = `cd '/work' && CLAUDE_CONFIG_DIR='${owner.dir}' `
    expect(ownerCommand?.startsWith(ownerPrefix)).toBe(true)
    const ownerParsed = tokenizeStartupCommand(
      ownerCommand?.slice(ownerPrefix.length) ?? '',
      'posix'
    )
    expect(ownerParsed.ok && ownerParsed.tokens).toEqual([
      'claude',
      '--resume',
      's-1',
      expect.stringMatching(/^--mcp-config=.+[/\\]claude-[0-9a-f]+\.json$/)
    ])
    await vi.waitFor(() => {
      expect(JSON.parse(readFileSync(owner.cache, 'utf8'))).toEqual({ plain: { timestamp: 2 } })
    })

    const systemDefault = cachedFolder('plain')
    await resume(`${CLAUDE_PROFILE_POINTER_ENV}=/dev/null`, systemDefault.dir)
    await vi.waitFor(() => {
      expect(JSON.parse(readFileSync(systemDefault.cache, 'utf8'))).toEqual({
        plain: { timestamp: 2 }
      })
    })
    expect(JSON.parse(readFileSync(selected.cache, 'utf8'))).toEqual({
      keyed: { timestamp: 1 },
      plain: { timestamp: 2 }
    })
  })
})
