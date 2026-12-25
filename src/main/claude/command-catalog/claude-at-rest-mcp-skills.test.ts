import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { MCP_SKILL_NOTICES } from '../../../shared/native-chat/input/composer/native-chat-reported-skill'
import * as botToolCredentials from '../../bots/tools/bot-tool-credentials'
import * as botToolCredentialsAsync from '../../bots/tools/bot-tool-credentials-async'
import * as mcpHostListLaunch from '../../mcp-servers/mcp-host-list-launch'
import * as E from '../../mcp-skills/mcp-skill-entries'
import type { McpSkillsServer } from '../../mcp-skills/mcp-skills-client'
import type { McpSkillsListing } from '../../mcp-skills/mcp-skills-listing'
import { CLAUDE_MCP_CONFIG_FLAG } from '../cli-capabilities/claude-cli-flag-support'
import { ClaudeAtRestCommandCatalog } from './claude-at-rest-commands'
import {
  CLAUDE_CLIENT_COMPOSED_MCP_SKILLS_FLAG,
  discoverClaudeAtRestMcpSkills,
  resolveAtRestClaudePlanReadOptions,
  resolveClaudeAtRestHttpMcpServers,
  type ClaudeAtRestMcpPolicyInputs
} from './claude-at-rest-mcp-skills'
import { createClaudeCommandCatalogProbe } from './claude-command-catalog-probe'

const digest = (char: string) => `sha256:${char.repeat(64)}`
const skill = (name: string, description = `${name} desc`) =>
  E.mcpSkillEntryOf({
    uri: `skill://${name}/SKILL.md`,
    frontmatter: { name, description },
    resources: [{ uri: `skill://${name}/SKILL.md`, digest: digest('a'), size: 1 }]
  })!
const listed = (...skills: E.McpSkillEntry[]): McpSkillsListing => ({ status: 'listed', skills })
const PRO = { subscriptionType: 'Claude Pro' }
const ALLOW_SETTINGS = { effective: {}, sources: [] }
const APPROVE_ALL_PROJECT_MCP = {
  effective: { enableAllProjectMcpServers: true },
  sources: [{ source: 'localSettings', settings: { enableAllProjectMcpServers: true } }]
}
const policySettings = (settings: Record<string, unknown>) => ({
  effective: settings,
  sources: [{ source: 'policySettings', settings }]
})

let root: string
let workspace: string
let accountHome: string
let hostFolder: string

function claudeRecord(workspaceId = 'ws-1', sessionId = 'session-at-rest-1'): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AtRestCommandCatalog and MCP server resolution read only these record fields.
  return {
    sessionId,
    provider: 'claude',
    location: { executionHostId: 'local', wslDistro: null, workspaceId },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome }
  } as unknown as AgentSessionRecord
}

function controlFrame(requestId: string, response: unknown): string {
  return JSON.stringify({
    type: 'control_response',
    response: { subtype: 'success', request_id: requestId, response }
  })
}

const writeJson = (file: string, data: unknown) => writeFile(file, JSON.stringify(data))
const writeProjectMcp = (mcpServers: Record<string, unknown>) =>
  writeJson(join(workspace, '.mcp.json'), { mcpServers })
const writeHostTools = (servers: Record<string, unknown>[]) =>
  writeJson(join(hostFolder, '.orca', 'bot-tools.json'), { version: 1, servers })
const baseProbe =
  (settings: unknown = APPROVE_ALL_PROJECT_MCP) =>
  async () => ({
    commands: [{ name: 'clear', kind: 'command' as const }],
    mcpPolicy: {
      version: '2.1.248',
      account: PRO,
      settings,
      env: { CLAUDE_CONFIG_DIR: accountHome }
    }
  })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-at-rest-mcp-'))
  workspace = join(root, 'workspace')
  accountHome = join(root, 'claude-account')
  hostFolder = join(root, 'host-list')
  botToolCredentials.useBotToolCredentialsRoot(join(root, 'bot-tool-credentials'))
  await Promise.all([
    mkdir(workspace, { recursive: true }),
    mkdir(accountHome, { recursive: true }),
    mkdir(join(hostFolder, '.orca'), { recursive: true })
  ])
})

afterEach(async () => {
  botToolCredentials.useBotToolCredentialsRoot(null)
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('Claude at-rest MCP skills discovery', () => {
  it('discovers HTTP MCP skills before the first prompt, honoring precedence, disabled entries, and Claude commands', async () => {
    await writeFile(
      join(workspace, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          'team-skills': { type: 'http', url: 'http://127.0.0.1/team-project' },
          'disabled-srv': { type: 'http', url: 'http://127.0.0.1/disabled', disabled: true },
          'stdio-srv': { type: 'stdio', command: 'node', args: ['server.js'] },
          'auth-srv': { type: 'http', url: 'http://127.0.0.1/auth' }
        }
      })
    )
    await writeFile(
      join(hostFolder, '.orca', 'bot-tools.json'),
      JSON.stringify({
        version: 1,
        servers: [
          { name: 'orca-http', url: 'http://127.0.0.1/orca-http' },
          // Project .mcp.json defines team-skills, so the host list entry must not shadow it.
          { name: 'team-skills', url: 'http://127.0.0.1/team-host' }
        ]
      })
    )

    let capturedStdin = ''
    const checkStartProbes: (boolean | undefined)[] = []
    const probedServers: McpSkillsServer[] = []
    const probe = createClaudeCommandCatalogProbe(
      {
        resolveCommand: async () => ({ command: 'claude', prefixArgs: [] }),
        resolveInheritedEnv: async () => ({ CLAUDE_CONFIG_DIR: accountHome }),
        resolveAuthPolicy: async () => ({ account: 'managed' }),
        runListing: async (launch) => {
          capturedStdin = launch.stdin ?? ''
          return [
            controlFrame('orca-command-discovery', {
              account: PRO,
              commands: [
                { name: 'clear', description: 'Clear conversation', builtin: true },
                { name: 'team-skills:taken', description: 'Claude own skill' }
              ]
            }),
            controlFrame('orca-command-settings', APPROVE_ALL_PROJECT_MCP)
          ].join('\n')
        }
      },
      {
        check: async (flag, _launch, _budgetMs, startProbe) => {
          checkStartProbes.push(startProbe)
          return flag.option === CLAUDE_CLIENT_COMPOSED_MCP_SKILLS_FLAG.option
            ? 'supported'
            : 'unknown'
        }
      }
    )

    const catalog = new ClaudeAtRestCommandCatalog({
      resolveWorkspacePath: async () => workspace,
      probe,
      mcpSkills: {
        hostListFolder: () => hostFolder,
        readPlanType: async () => 'pro',
        list: async (server) => {
          probedServers.push(server)
          if (server.name === 'team-skills') {
            return listed(skill('code-review', 'Review PRs'), skill('taken', 'Shadowed'))
          }
          if (server.name === 'orca-http') {
            return listed(skill('deploy', 'Deploy app'))
          }
          if (server.name === 'auth-srv') {
            return { status: 'unauthorized' }
          }
          return { status: 'none' }
        }
      }
    })

    const commands = await catalog.settled(claudeRecord(), 5_000, true)
    expect(capturedStdin).toContain('"subtype":"initialize"')
    expect(capturedStdin).toContain('"subtype":"get_settings"')
    expect(checkStartProbes).toEqual([false, false])
    expect(
      probedServers.map((server) => (server.transport === 'http' ? [server.name, server.url] : []))
    ).toEqual([
      ['team-skills', 'http://127.0.0.1/team-project'],
      ['auth-srv', 'http://127.0.0.1/auth'],
      ['orca-http', 'http://127.0.0.1/orca-http']
    ])
    expect(commands).toEqual([
      {
        name: 'clear',
        kind: 'command',
        kindUnspecified: true,
        builtin: true,
        description: 'Clear conversation'
      },
      {
        name: 'team-skills:taken',
        kind: 'command',
        kindUnspecified: true,
        description: 'Claude own skill'
      },
      { name: 'team-skills:code-review', kind: 'skill', description: 'Review PRs', mcp: true },
      {
        name: 'auth-srv:',
        kind: 'skill',
        description: MCP_SKILL_NOTICES.signInNotShared,
        unavailableReason: MCP_SKILL_NOTICES.signInNotShared,
        mcp: true
      },
      { name: 'orca-http:deploy', kind: 'skill', description: 'Deploy app', mcp: true }
    ])
    catalog.dispose()
  })

  it('fails closed on old/unknown CLI versions, missing/denied policy, strictPluginOnly, and read-only/refused host servers', async () => {
    await writeProjectMcp({
      'project-srv': { type: 'http', url: 'http://127.0.0.1/project' }
    })
    await writeHostTools([{ name: 'host-srv', url: 'http://127.0.0.1/host' }])

    let listCalls = 0
    const runWith = (
      policyInputs: ClaudeAtRestMcpPolicyInputs,
      extra?: { planType?: string; readOnly?: boolean }
    ) =>
      discoverClaudeAtRestMcpSkills({
        record: claudeRecord(),
        cwd: workspace,
        accountHomePath: accountHome,
        policyInputs: { env: { CLAUDE_CONFIG_DIR: accountHome }, ...policyInputs },
        signal: new AbortController().signal,
        deps: {
          hostListFolder: () => hostFolder,
          readPlanType: async () => extra?.planType,
          readOnlySession: () => extra?.readOnly === true,
          list: async (server) => {
            listCalls += 1
            return listed(skill(`${server.name}-skill`))
          }
        }
      })

    const blockedCases: [ClaudeAtRestMcpPolicyInputs, string | undefined][] = [
      [{ version: '2.1.247', account: PRO, settings: ALLOW_SETTINGS }, 'pro'],
      [{ version: null, account: PRO, settings: ALLOW_SETTINGS }, 'pro'],
      [{ version: '2.1.248', account: PRO, settings: null }, 'pro'],
      [
        { version: '2.1.248', account: PRO, settings: { ...ALLOW_SETTINGS, withheld: true } },
        'pro'
      ],
      [
        {
          version: '2.1.248',
          account: PRO,
          settings: policySettings({ disableDirectMcpSkills: true })
        },
        'pro'
      ],
      [
        {
          version: '2.1.248',
          account: PRO,
          settings: policySettings({ strictPluginOnlyCustomization: true })
        },
        'pro'
      ],
      [
        {
          version: '2.1.248',
          account: { subscriptionType: 'Claude Enterprise' },
          settings: ALLOW_SETTINGS
        },
        'enterprise'
      ]
    ]
    for (const [policyInputs, planType] of blockedCases) {
      expect((await runWith(policyInputs, { planType })).rows).toEqual([])
    }
    expect(listCalls).toBe(0)

    const enterpriseAllowed = await runWith(
      {
        version: '2.1.248',
        account: { subscriptionType: 'Claude Enterprise' },
        settings: {
          effective: { disableDirectMcpSkills: false, enableAllProjectMcpServers: true },
          sources: [
            { source: 'policySettings', settings: { disableDirectMcpSkills: false } },
            { source: 'localSettings', settings: { enableAllProjectMcpServers: true } }
          ]
        }
      },
      { planType: 'enterprise' }
    )
    expect(enterpriseAllowed.rows.map((row) => row.name)).toEqual([
      'project-srv:project-srv-skill',
      'host-srv:host-srv-skill'
    ])

    const readOnlyRows = await runWith(
      { version: '2.1.248', account: PRO, settings: APPROVE_ALL_PROJECT_MCP },
      { planType: 'pro', readOnly: true }
    )
    expect(readOnlyRows.rows.map((row) => row.name)).toEqual(['project-srv:project-srv-skill'])

    const refusedHostRows = await runWith(
      {
        version: '2.1.248',
        mcpConfigRefused: true,
        account: PRO,
        settings: APPROVE_ALL_PROJECT_MCP
      },
      { planType: 'pro' }
    )
    expect(refusedHostRows.rows.map((row) => row.name)).toEqual(['project-srv:project-srv-skill'])

    // Verify createClaudeCommandCatalogProbe forwards CLAUDE_MCP_CONFIG_FLAG refusal.
    const probe = createClaudeCommandCatalogProbe(
      {
        resolveCommand: async () => ({ command: 'claude', prefixArgs: [] }),
        resolveInheritedEnv: async () => ({ CLAUDE_CONFIG_DIR: accountHome }),
        resolveAuthPolicy: async () => ({ account: 'managed' }),
        runListing: async () =>
          [
            controlFrame('orca-command-discovery', {
              account: PRO,
              commands: [{ name: 'clear', description: 'Clear', builtin: true }]
            }),
            controlFrame('orca-command-settings', APPROVE_ALL_PROJECT_MCP)
          ].join('\n')
      },
      {
        check: async (flag) =>
          flag.option === CLAUDE_MCP_CONFIG_FLAG.option ? 'unsupported' : 'supported'
      }
    )
    const probed = await probe({ cwd: workspace, accountHomePath: accountHome })
    expect(Array.isArray(probed)).toBe(false)
    if (!Array.isArray(probed)) {
      expect(probed.mcpPolicy?.mcpConfigRefused).toBe(true)
      expect(probed.mcpPolicy?.cliSupportsClientComposed).toBe(true)
    }
  })

  it('rescans when .mcp.json changes and publishes late-arriving skills from a slow HTTP server', async () => {
    let releaseSlow!: () => void
    let slowReady = false
    const changes: number[] = []
    const catalog = new ClaudeAtRestCommandCatalog({
      resolveWorkspacePath: async () => workspace,
      probe: baseProbe(),
      mcpSkills: {
        hostListFolder: () => hostFolder,
        readPlanType: async () => 'pro',
        budgetMs: 25,
        list: async (server) => {
          if (server.name === 'slow-srv' && !slowReady) {
            await new Promise<void>((resolve) => {
              releaseSlow = () => {
                slowReady = true
                resolve()
              }
            })
          }
          return listed(skill('fast-review'))
        }
      }
    })
    catalog.onChange(() => changes.push(Date.now()))

    // 1. Before any .mcp.json exists, only base commands appear.
    const initial = await catalog.settled(claudeRecord(), 5_000, true)
    expect(initial?.map((row) => row.name)).toEqual(['clear'])

    // 2. Adding an HTTP server in .mcp.json changes the stamp; slow server doesn't block base commands,
    //    and once it settles, stale() refreshes and publishes the MCP skill.
    await writeFile(
      join(workspace, '.mcp.json'),
      JSON.stringify({
        mcpServers: { 'slow-srv': { type: 'http', url: 'http://127.0.0.1/slow' } }
      })
    )
    const duringSlow = await catalog.settled(claudeRecord(), 5_000, true)
    expect(duringSlow?.map((row) => row.name)).toEqual(['clear'])
    expect(catalog.snapshot(claudeRecord()).commandsPending).toBe(true)

    const beforeRelease = changes.length
    releaseSlow()
    await vi.waitFor(() => {
      expect(changes.length).toBeGreaterThan(beforeRelease)
      expect(catalog.snapshot(claudeRecord()).commands?.map((row) => row.name)).toEqual([
        'clear',
        'slow-srv:fast-review'
      ])
      expect(catalog.snapshot(claudeRecord()).commandsPending).toBe(false)
    })
    catalog.dispose()
  })

  it('publishes late skills incrementally, notifies when pending clears without skills, and aborts on retire', async () => {
    await writeFile(
      join(workspace, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          'late-a': { type: 'http', url: 'http://127.0.0.1/late-a' },
          'late-b': { type: 'http', url: 'http://127.0.0.1/late-b' }
        }
      })
    )
    let releaseA!: () => void
    let releaseB!: () => void
    let probeCalls = 0
    let changeCount = 0
    const signals: AbortSignal[] = []
    const catalog = new ClaudeAtRestCommandCatalog({
      resolveWorkspacePath: async () => workspace,
      probe: async () => {
        probeCalls += 1
        return baseProbe()()
      },
      mcpSkills: {
        hostListFolder: () => hostFolder,
        readPlanType: async () => 'pro',
        budgetMs: 25,
        list: async (server, options) => {
          if (options?.signal) {
            signals.push(options.signal)
          }
          if (server.name === 'late-a') {
            await new Promise<void>((resolve) => {
              releaseA = resolve
            })
            return listed(skill('early-late'))
          }
          await new Promise<void>((resolve) => {
            releaseB = resolve
          })
          return { status: 'none' }
        }
      }
    })
    catalog.onChange(() => {
      changeCount += 1
    })

    const initial = await catalog.settled(claudeRecord(), 5_000, true)
    expect(initial?.map((row) => row.name)).toEqual(['clear'])
    expect(catalog.snapshot(claudeRecord()).commandsPending).toBe(true)

    releaseA()
    await vi.waitFor(() => {
      expect(catalog.snapshot(claudeRecord()).commands?.map((row) => row.name)).toEqual([
        'clear',
        'late-a:early-late'
      ])
    })
    expect(catalog.snapshot(claudeRecord()).commandsPending).toBe(true)
    const changesBeforeB = changeCount

    releaseB()
    await vi.waitFor(() => {
      expect(catalog.snapshot(claudeRecord()).commandsPending).toBe(false)
    })
    expect(changeCount).toBeGreaterThan(changesBeforeB)
    expect(probeCalls).toBe(1)

    // Retiring a workspace while pending work is active aborts its enrichment signal.
    await writeFile(
      join(workspace, '.mcp.json'),
      JSON.stringify({
        mcpServers: { 'retire-srv': { type: 'http', url: 'http://127.0.0.1/retire' } }
      })
    )
    signals.length = 0
    await catalog.settled(claudeRecord(), 5_000, true)
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(false)
    catalog.retireContext('ws-1')
    expect(signals[0]?.aborted).toBe(true)
    catalog.dispose()
  })

  it('skips MCP contact on passive reads and rescans once an explicit menu open arrives', async () => {
    await writeProjectMcp({
      'lazy-srv': { type: 'http', url: 'http://127.0.0.1/lazy' }
    })
    let listCalls = 0
    const catalog = new ClaudeAtRestCommandCatalog({
      resolveWorkspacePath: async () => workspace,
      probe: baseProbe(),
      mcpSkills: {
        hostListFolder: () => hostFolder,
        readPlanType: async () => 'pro',
        list: async () => {
          listCalls += 1
          return listed(skill('on-demand'))
        }
      }
    })

    catalog.read(claudeRecord())
    await vi.waitFor(() => {
      expect(catalog.snapshot(claudeRecord()).commands?.map((row) => row.name)).toEqual(['clear'])
    })
    expect(listCalls).toBe(0)

    const demanded = await catalog.settled(claudeRecord(), 5_000, true)
    expect(listCalls).toBe(1)
    expect(demanded?.map((row) => row.name)).toEqual(['clear', 'lazy-srv:on-demand'])
    catalog.dispose()
  })

  it('separates cache entries by read-only scope in the same workspace', async () => {
    await writeProjectMcp({
      'project-srv': { type: 'http', url: 'http://127.0.0.1/project' }
    })
    await writeHostTools([{ name: 'host-srv', url: 'http://127.0.0.1/host' }])
    const normal = claudeRecord('ws-1', 'normal-session')
    const readOnly = claudeRecord('ws-1', 'read-only-session')
    const catalog = new ClaudeAtRestCommandCatalog({
      resolveWorkspacePath: async () => workspace,
      probe: baseProbe(),
      mcpSkills: {
        hostListFolder: () => hostFolder,
        readPlanType: async () => 'pro',
        readOnlySession: (sessionId) => sessionId === readOnly.sessionId,
        list: async (server) => listed(skill(`${server.name}-skill`))
      }
    })

    const normalCommands = await catalog.settled(normal, 5_000, true)
    const readOnlyCommands = await catalog.settled(readOnly, 5_000, true)
    expect(normalCommands?.map((row) => row.name)).toEqual([
      'clear',
      'project-srv:project-srv-skill',
      'host-srv:host-srv-skill'
    ])
    expect(readOnlyCommands?.map((row) => row.name)).toEqual([
      'clear',
      'project-srv:project-srv-skill'
    ])
    catalog.dispose()
  })

  it('requires trusted approval for .mcp.json servers and respects disabledMcpjsonServers', async () => {
    await writeProjectMcp({
      'proj-a': { type: 'http', url: 'https://a.example/mcp' },
      'proj-b': { type: 'http', url: 'https://b.example/mcp' }
    })
    const resolve = (settings: unknown) =>
      resolveClaudeAtRestHttpMcpServers({
        record: claudeRecord(),
        cwd: workspace,
        accountHomePath: accountHome,
        env: { CLAUDE_CONFIG_DIR: accountHome },
        settings,
        mcpConfigRefused: false,
        readOnly: true
      })
    // Repo-committed projectSettings must never self-approve .mcp.json servers.
    expect(
      await resolve({
        effective: { enableAllProjectMcpServers: true },
        sources: [{ source: 'projectSettings', settings: { enableAllProjectMcpServers: true } }]
      })
    ).toEqual([])
    // localSettings enableAll works while disabledMcpjsonServers still blocks proj-b.
    const approvedByLocal = await resolve({
      effective: { enableAllProjectMcpServers: true, disabledMcpjsonServers: ['proj-b'] },
      sources: [{ source: 'localSettings', settings: { enableAllProjectMcpServers: true } }]
    })
    expect(approvedByLocal.map((t) => (t.kind === 'http' ? t.server.name : ''))).toEqual(['proj-a'])
    // Account global config projects[workspace].enabledMcpjsonServers approves only named server.
    await writeFile(
      join(accountHome, '.claude.json'),
      JSON.stringify({
        projects: { [workspace]: { enabledMcpjsonServers: ['proj-b'] } }
      })
    )
    const approvedByConfig = await resolve(ALLOW_SETTINGS)
    expect(approvedByConfig.map((t) => (t.kind === 'http' ? t.server.name : ''))).toEqual([
      'proj-b'
    ])
  })

  it('withholds credentials on non-HTTPS non-loopback targets and skips unsafe saved credentials', async () => {
    await writeFile(
      join(workspace, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          'plain-remote': {
            type: 'http',
            url: 'http://remote.example/mcp',
            headers: { Authorization: 'Bearer secret' }
          },
          'https-remote': {
            type: 'http',
            url: 'https://remote.example/mcp',
            headers: { Authorization: 'Bearer ok' }
          },
          'loopback-http': {
            type: 'http',
            url: 'http://127.0.0.1/mcp',
            headers: { Authorization: 'Bearer local' }
          }
        }
      })
    )
    vi.spyOn(mcpHostListLaunch, 'mcpServerEntriesForLaunch').mockResolvedValue({
      entries: [
        {
          id: null,
          server: {
            name: 'host-plain',
            url: 'http://host.example/mcp',
            headers: { Authorization: 'Bearer drop' }
          }
        },
        {
          id: null,
          server: {
            name: 'host-saved-plain',
            url: 'http://saved.example/mcp',
            credential: 'cred-plain'
          }
        },
        {
          id: null,
          server: {
            name: 'host-saved-https',
            url: 'https://saved.example/mcp',
            credential: 'cred-https'
          }
        }
      ],
      sharedProcesses: new Map(),
      digestOf: () => ''
    })
    vi.spyOn(botToolCredentialsAsync, 'readBotToolCredentialsReader').mockResolvedValue({
      oauth: () => null,
      unreadable: () => false,
      has: () => true,
      credential: (id) =>
        id === 'cred-plain'
          ? { url: 'http://saved.example/mcp', headers: { Authorization: 'Bearer plain' } }
          : { url: 'https://saved.example/mcp', headers: { Authorization: 'Bearer safe' } }
    })
    const targets = await resolveClaudeAtRestHttpMcpServers({
      record: claudeRecord(),
      cwd: workspace,
      accountHomePath: accountHome,
      env: { CLAUDE_CONFIG_DIR: accountHome },
      settings: APPROVE_ALL_PROJECT_MCP,
      mcpConfigRefused: false,
      readOnly: false,
      hostListFolder: () => hostFolder
    })
    expect(
      targets.map((t) => (t.kind === 'http' ? [t.server.name, t.server.headers] : [t.name]))
    ).toEqual([
      ['plain-remote', {}],
      ['https-remote', { Authorization: 'Bearer ok' }],
      ['loopback-http', { Authorization: 'Bearer local' }],
      ['host-plain', {}],
      ['host-saved-https', { Authorization: 'Bearer safe' }]
    ])
  })

  it('enforces bot host-MCP entitlement, effective workspace key, and Claude-managed OAuth matching', async () => {
    await writeFile(
      join(hostFolder, '.orca', 'bot-tools.json'),
      JSON.stringify({
        version: 1,
        servers: [
          {
            name: 'repo-only',
            url: 'https://repo.example/mcp',
            workspaces: { later: false, on: ['repo-primary'], off: [] }
          },
          {
            name: 'home-only',
            url: 'https://home.example/mcp',
            workspaces: { later: false, on: ['ws-bot-home'], off: [] }
          },
          { name: 'claude-oauth', url: 'https://oauth.example/mcp' }
        ]
      })
    )
    const botDenied = claudeRecord('ws-bot-home', 'bot-denied')
    const botProject = claudeRecord('ws-bot-home', 'bot-project')
    const probed: string[] = []
    const catalog = new ClaudeAtRestCommandCatalog({
      resolveWorkspacePath: async () => workspace,
      probe: baseProbe(ALLOW_SETTINGS),
      mcpSkills: {
        hostListFolder: () => hostFolder,
        readOAuthMetadata: async () => ({
          planType: 'pro',
          mcpOAuthServers: [{ name: 'claude-oauth', url: 'https://oauth.example/mcp' }]
        }),
        hostMcpAccess: (record) =>
          record.sessionId === botDenied.sessionId
            ? { allowed: false, workspaceKey: null }
            : { allowed: true, workspaceKey: 'repo-primary' },
        list: async (server) => {
          probed.push(server.name)
          return listed(skill(`${server.name}-skill`))
        }
      }
    })
    const deniedRows = await catalog.settled(botDenied, 5_000, true)
    const projectRows = await catalog.settled(botProject, 5_000, true)
    expect(deniedRows?.map((row) => row.name)).toEqual(['clear'])
    expect(projectRows?.map((row) => row.name)).toEqual([
      'clear',
      'repo-only:repo-only-skill',
      'claude-oauth:'
    ])
    expect(probed).toEqual(['repo-only'])
    catalog.dispose()
  })

  it('derives managed plan lookup from the unpinned system default and respects --strict-mcp-config', async () => {
    const home = join(root, 'home')
    const customSystem = join(root, 'custom-claude')
    const managedHome = join(root, 'managed-claude')
    expect(
      resolveAtRestClaudePlanReadOptions(managedHome, {
        homeDir: home,
        systemConfigDir: customSystem
      })
    ).toEqual({ managed: true })
    expect(
      resolveAtRestClaudePlanReadOptions(customSystem, {
        homeDir: home,
        systemConfigDir: customSystem
      })
    ).toEqual({ managed: false, systemConfigDir: customSystem })
    expect(resolveAtRestClaudePlanReadOptions(join(home, '.claude'), { homeDir: home })).toEqual({
      managed: false
    })

    await writeFile(
      join(workspace, '.mcp.json'),
      JSON.stringify({
        mcpServers: { 'project-srv': { type: 'http', url: 'http://127.0.0.1/project' } }
      })
    )
    const probe = createClaudeCommandCatalogProbe({
      resolveCommand: async () => ({ command: 'claude', prefixArgs: [] }),
      resolveInheritedEnv: async () => ({ CLAUDE_CONFIG_DIR: accountHome }),
      resolveAuthPolicy: async () => ({ account: 'managed' }),
      runListing: async () =>
        [
          controlFrame('orca-command-discovery', {
            account: PRO,
            commands: [{ name: 'clear', description: 'Clear', builtin: true }]
          }),
          controlFrame('orca-command-settings', ALLOW_SETTINGS)
        ].join('\n')
    })
    const probed = await probe({
      cwd: workspace,
      accountHomePath: accountHome,
      discovery: async () => ['--strict-mcp-config']
    })
    expect(Array.isArray(probed)).toBe(false)
    if (!Array.isArray(probed)) {
      expect(probed.mcpPolicy?.strictMcpConfig).toBe(true)
      const listCalls: string[] = []
      const result = await discoverClaudeAtRestMcpSkills({
        record: claudeRecord(),
        cwd: workspace,
        accountHomePath: accountHome,
        policyInputs: { ...probed.mcpPolicy!, version: '2.1.248' },
        signal: new AbortController().signal,
        deps: {
          hostListFolder: () => hostFolder,
          readPlanType: async () => 'pro',
          list: async (server) => {
            listCalls.push(server.name)
            return listed(skill('should-not-run'))
          }
        }
      })
      expect(listCalls).toEqual([])
      expect(result.rows).toEqual([])
    }
  })

  it('applies config precedence before filtering out unrepresentable own entries', async () => {
    await writeJson(join(accountHome, '.claude.json'), {
      mcpServers: {
        tools: { type: 'http', url: 'https://user.example/mcp' },
        'proj-shadow': { type: 'http', url: 'https://user-proj.example/mcp' },
        'sse-shadow': { type: 'http', url: 'https://user-sse.example/mcp' },
        'local-wins': { type: 'http', url: 'https://user-local.example/mcp' }
      },
      projects: {
        [workspace]: {
          mcpServers: {
            tools: {
              type: 'http',
              url: 'https://local.example/mcp',
              headers: { Authorization: 'Bearer ${LOCAL_TOKEN}' }
            },
            'local-wins': { type: 'http', url: 'https://local-wins.example/mcp' }
          }
        }
      }
    })
    await writeProjectMcp({
      'proj-shadow': {
        type: 'http',
        url: 'https://proj.example/mcp',
        headers: { Authorization: 'Bearer ${PROJ_TOKEN}' }
      },
      'sse-shadow': { type: 'sse', url: 'https://proj-sse.example/sse' },
      'local-wins': {
        type: 'http',
        url: 'https://proj-local.example/mcp',
        headers: { Authorization: 'Bearer ${PROJ_TOKEN}' }
      }
    })
    await writeHostTools([{ name: 'tools', url: 'https://host.example/mcp' }])
    const targets = await resolveClaudeAtRestHttpMcpServers({
      record: claudeRecord(),
      cwd: workspace,
      accountHomePath: accountHome,
      env: { CLAUDE_CONFIG_DIR: accountHome },
      settings: APPROVE_ALL_PROJECT_MCP,
      mcpConfigRefused: false,
      readOnly: false,
      hostListFolder: () => hostFolder
    })
    expect(
      targets.map((t) => (t.kind === 'http' ? [t.server.name, t.server.url] : [t.name]))
    ).toEqual([['local-wins', 'https://local-wins.example/mcp']])
  })
})
