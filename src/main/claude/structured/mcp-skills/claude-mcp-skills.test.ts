import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { MCP_SKILL_NOTICES } from '../../../../shared/native-chat/input/composer/native-chat-reported-skill'
import * as E from '../../../mcp-skills/mcp-skill-entries'
import type { McpSkillsServer } from '../../../mcp-skills/mcp-skills-client'
import type { McpSkillsListing } from '../../../mcp-skills/mcp-skills-listing'
import type { ClaudeMcpOAuthEntry } from '../../../rate-limits/providers/claude/claude-oauth-credentials'
import { ClaudeSlashCommandCatalog } from '../../command-catalog/claude-slash-command-catalog'
import { MAX_CLAUDE_COMMANDS } from '../../command-catalog/claude-slash-command-descriptors'
import type { ClaudeSession } from '../claude-structured-session-state'
import { ClaudeDispatchContentError } from '../dispatch/claude-structured-dispatch-content'
import * as S from './claude-mcp-skills'
import * as M from './claude-mcp-skill-session'

type Status = McpServerStatus['status']
type Cfg = McpServerStatus['config']
const srv = (name: string, config: Cfg, status: Status = 'connected', source?: string) =>
  ({ name, status, config, ...(source ? { source } : {}) }) satisfies McpServerStatus
const http = (name: string, status?: Status, source?: string) =>
  srv(name, { type: 'http', url: `http://127.0.0.1/${name}` }, status, source)
const stdio = (name: string, source?: string, status?: Status) =>
  srv(name, { type: 'stdio', command: `${name}-server`, args: ['--serve'] }, status, source)
const r = (uri: string, c: string) => ({ uri, digest: `sha256:${c.repeat(64)}`, size: 1 })
const sk = (name: string, uri = `skill://${name}/SKILL.md`) =>
  E.mcpSkillEntryOf({
    uri,
    frontmatter: { name, description: 'D.' },
    resources: [r(uri, 'a'), r(uri.replace(/SKILL\.md$/, 'ref.md'), 'b')]
  })!
const listed = (...skills: E.McpSkillEntry[]): McpSkillsListing => ({ status: 'listed', skills })
const gate = () => {
  let open!: () => void
  return { p: new Promise<void>((res) => (open = res)), open }
}
const T = 'team-skills'
const PLUG = 'plugin:acme-tools:other-skills'
const listings: Record<string, McpSkillsListing> = {
  [T]: listed(sk('code-review')),
  'other-skills': listed(sk('code-review')),
  [PLUG]: listed(sk('code-review')),
  acme: listed(sk('r', 'skill://a/b/r/SKILL.md'), sk('r', 'skill://a/s/r/SKILL.md')),
  plugin: listed(
    sk('w', 'skill://a:b:c/w/SKILL.md'),
    sk('w', 'skill://z/w/SKILL.md'),
    sk('d', 'skill://x/d/SKILL.md'),
    sk('d', 'https://x/d/SKILL.md')
  ),
  'plugin:a:b': listed(sk('w', 'skill://c/w/SKILL.md'), sk('w', 'skill://d/w/SKILL.md')),
  login: { status: 'unauthorized' }
}
const PRO = { subscriptionType: 'Claude Pro' }
const NP = { effective: {}, sources: [] }
const pol = (s: Record<string, unknown>, source = 'policySettings') => ({
  effective: s,
  sources: [{ source, settings: s }]
})
const sessionOf = (mcpSkills?: S.ClaudeMcpSkills, ver: string | null = '2.1.248', conn?: unknown) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub fields.
  ({
    ...(mcpSkills ? { mcpSkills } : {}),
    commands: { commands: [] },
    initialization: {
      cwd: '/work',
      mcpServers: {
        [T]: { type: 'stdio', command: `${T}-server`, env: { API_TOKEN: 's1' } },
        idle: { type: 'stdio', command: 'idle-server' }
      },
      facts: Promise.resolve({
        initialization: { account: PRO, ...(ver ? { claude_code_version: ver } : {}) }
      })
    },
    ...(conn ? { connection: conn } : {})
  }) as unknown as ClaudeSession
const listOf = async (s: McpSkillsServer) => listings[s.name] ?? { status: 'none' }
const connOf = (status: () => Promise<McpServerStatus[]>) => ({
  closed: false,
  mcp: { status },
  getSettings: async () => NP
})
type Src = S.ClaudeMcpSkillsSources
type Opts = Partial<Pick<Src, 'list' | 'resolveStdio' | 'probeStdioServer'>> & {
  settings?: unknown
  account?: unknown
  skills?: S.ClaudeMcpSkills
  planType?: string
  mcpOAuthServers?: readonly ClaudeMcpOAuthEntry[]
}
async function refreshed(statuses: McpServerStatus[], opts: Opts = {}) {
  const skills = opts.skills ?? new S.ClaudeMcpSkills()
  await skills.refresh({
    status: async () => statuses,
    settings: async () => ('settings' in opts ? opts.settings : NP),
    account: async () => ('account' in opts ? opts.account : PRO),
    oauthMetadata: async () => ({ planType: opts.planType, mcpOAuthServers: opts.mcpOAuthServers }),
    list: opts.list ?? listOf,
    resolveStdio: opts.resolveStdio,
    probeStdioServer: opts.probeStdioServer
  })
  return skills
}
const names = (s?: S.ClaudeMcpSkills) => s?.withRows([])?.map((row) => row.name)

describe('ClaudeMcpSkills policy, concurrency & namespacing', () => {
  it('namespaces skills, escapes delimiters, surfaces notices, and yields to Claude', async () => {
    const ok = [T, 'other-skills', 'acme', 'plugin', 'plugin:a:b', 'login'].map((n) => http(n))
    const skills = await refreshed([
      ...ok,
      http('slow', 'pending'),
      http('oauth', 'needs-auth'),
      srv('sse', { type: 'sse', url: 'http://127.0.0.1/s' }, 'pending'),
      srv('sdk', { type: 'sdk', name: 'sdk' }, 'needs-auth')
    ])
    const claude = [{ name: 'other-skills:code-review', kind: 'skill' as const }]
    const shown = skills.withRows(claude)?.map((x) => `${x.name}${x.unavailableReason ? '!' : ''}`)
    expect(shown?.join(',')).toBe(
      `other-skills:code-review,${T}:code-review,acme:b/r,acme:s/r,` +
        'plugin:a%3Ab%3Ac/w,plugin:z/w,plugin:skill%3A//x/d,plugin:https%3A//x/d,' +
        'plugin:a:b:c/w,plugin:a:b:d/w,login:!,slow:!,oauth:!'
    )
    expect(skills.offerFor('other-skills:code-review', claude)).toBeUndefined()
    const parse = (p: string) => {
      const m = S.claudeMcpSkillInvocation(p)
      return m ? `${m.server}|${m.name}|${m.request}` : null
    }
    const pairs: [string, string | null][] = [
      ['/acme:b/r hi', 'acme|acme:b/r|hi'],
      [`/${PLUG}:code-review hi`, `${PLUG}|${PLUG}:code-review|hi`],
      ['/plugin:a%3Ab%3Ac/w hi', 'plugin|plugin:a%3Ab%3Ac/w|hi'],
      ['/plugin:a:b:c/w hi', 'plugin:a:b|plugin:a:b:c/w|hi'],
      ['/var/log/a.log:12 err', null]
    ]
    expect(pairs.map(([p]) => parse(p))).toEqual(pairs.map(([, e]) => e))
  })

  it('fails closed on policy, org plans, cosmetic names, API keys, and strictPluginOnly', async () => {
    const dis = (v: boolean, src?: string) => pol({ disableDirectMcpSkills: v }, src)
    const dual = { effective: {}, sources: [dis(false).sources[0], dis(true).sources[0]] }
    const plan = (subscriptionType: string) => ({ subscriptionType })
    const cases: [unknown, unknown, string | undefined, number][] = [
      [null, PRO, undefined, 0],
      [NP, {}, 'pro', 0],
      [NP, plan('Claude API'), 'pro', 0],
      [NP, { ...PRO, apiKeySource: 'ANTHROPIC_API_KEY' }, 'pro', 0],
      [NP, plan('Claude Max'), undefined, 1],
      [NP, plan('Claude Max for Enterprise'), undefined, 0],
      [NP, plan('Claude Max for Enterprise'), 'enterprise', 0],
      [dis(false), plan('Claude Max for Enterprise'), 'enterprise', 1],
      [{ ...NP, withheld: true }, PRO, undefined, 0],
      [dis(true, 'userSettings'), PRO, undefined, 1],
      [dis(true), PRO, undefined, 0],
      [dual, PRO, undefined, 0],
      [NP, plan('Claude Enterprise'), undefined, 0],
      [dis(false, 'userSettings'), plan('Claude Enterprise'), undefined, 0],
      [dis(false), plan('Claude Enterprise'), undefined, 1]
    ]
    for (const [settings, account, planType, expected] of cases) {
      const s = await refreshed([http(T)], { settings, account, planType })
      expect(s.withRows([]) ?? []).toHaveLength(expected)
    }
    const strict = await refreshed(
      [http(T, 'connected', 'user'), http(PLUG, 'connected', 'plugin')],
      {
        settings: pol({ strictPluginOnlyCustomization: true })
      }
    )
    expect(names(strict)).toEqual([`${PLUG}:code-review`])
    expect([strict.dropServer('plugin'), strict.dropServer(PLUG)]).toEqual([false, true])
    expect(strict.formerServerOf(`${PLUG}:code-review`, [])).toBe(PLUG)
    const active = await refreshed([http(T)])
    await refreshed([http(T)], { settings: null, skills: active })
    expect(active.withRows([])).toEqual([])
  })

  it('probes dynamic stdio on demand and fences in-flight discovery on drop/reconnect', async () => {
    const probed: McpSkillsServer[] = []
    const session = sessionOf()
    const rows = [stdio(T, 'dynamic'), stdio('proj', 'project'), stdio(PLUG, 'plugin')]
    const list = async (s: McpSkillsServer) => (probed.push(s), listOf(s))
    const resolveStdio = (row: McpServerStatus) => M.resolveClaudeStdioServer(session, row)
    const skills = await refreshed(rows, { list, resolveStdio })
    expect(probed).toEqual([])
    await refreshed(rows, { skills, list, resolveStdio, probeStdioServer: T })
    expect(probed).toMatchObject([{ name: T, env: { API_TOKEN: 's1' } }])
    expect([resolveStdio(rows[1]), resolveStdio(rows[2])]).toEqual([null, null])

    const [g1, g2] = [gate(), gate()]
    const hs = await refreshed([http(T)])
    const dropRead = refreshed([http(T)], {
      skills: hs,
      list: async () => (await g1.p, listings[T])
    })
    expect(hs.dropServer(T)).toBe(true)
    g1.open()
    await dropRead
    expect([hs.offerFor(`${T}:code-review`, []), hs.withRows([])]).toEqual([undefined, []])

    const ss = new S.ClaudeMcpSkills()
    let attempt = 0
    const flakey = async (s: McpSkillsServer): Promise<McpSkillsListing> =>
      (attempt += 1) === 1 ? (await g2.p, { status: 'none' }) : listOf(s)
    const opts = { skills: ss, list: flakey, resolveStdio }
    const stale = refreshed([rows[0]], { ...opts, probeStdioServer: T })
    ss.clearCheckedServer(T)
    const recovered = refreshed([rows[0]], opts)
    g2.open()
    await Promise.all([stale, recovered])
    expect(names(ss)).toEqual([`${T}:code-review`])
  })

  it('skips probing a Claude OAuth HTTP server unless the config sends its own auth', async () => {
    const probed: string[] = []
    const list = async (s: McpSkillsServer): Promise<McpSkillsListing> => {
      probed.push(s.name)
      return listed(sk('probe-ok'))
    }
    const url = 'https://ha.local/api/mcp'
    const statuses: McpServerStatus[] = [
      srv('home-assistant', { type: 'http', url }),
      srv('explicit-auth', { type: 'http', url, headers: { Authorization: 'Bearer user-token' } })
    ]
    const skills = await refreshed(statuses, {
      list,
      mcpOAuthServers: [
        { name: 'home-assistant', url },
        { name: 'explicit-auth', url }
      ]
    })

    expect(probed).toEqual(['explicit-auth'])
    const rows = skills.withRows([]) ?? []
    expect(rows.find((row) => row.name === 'home-assistant:')?.unavailableReason).toBe(
      MCP_SKILL_NOTICES.signInNotShared
    )
  })

  it('sends an MCP prompt only once its server, plugin servers included, is connected', async () => {
    const send = (text: string, status: () => Promise<unknown>) =>
      M.withClaudeMcpSkill(sessionOf(undefined, null, { mcp: { status } }), [
        { type: 'text', text }
      ]).then(
        () => 'sent',
        (error) => error.failure?.kind
      )
    const status = async () => [
      { name: 'plugin:kit:team', status: 'connected' },
      { name: 'down', status: 'failed' }
    ]

    expect(await send('/plugin:kit:team:greet (MCP) Ada', status)).toBe('sent')
    expect(await send('/down:greet (MCP)', status)).toBe('commandUnavailable')
    expect(await send('/removed:greet (MCP)', status)).toBe('commandUnavailable')
    expect(await send('/down:greet (MCP)', () => Promise.reject(new Error('timed out')))).toBe(
      'commandUnavailable'
    )
  })

  it('keeps resource-backed MCP skills distinct from colliding CLI MCP prompts', async () => {
    const skills = await refreshed([http(T)])
    expect(skills.withRows(undefined)?.map((row) => row.name)).toEqual([`${T}:code-review`])
    const catalog = new ClaudeSlashCommandCatalog(undefined, {
      commands: [
        { name: `${T}:code-review (MCP)`, description: 'CLI prompt' },
        { name: 'hc:only-prompt (MCP)', description: 'Uncontested prompt' }
      ]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub fields.
    const chat = {
      ...sessionOf(skills),
      commands: catalog
    } as unknown as ClaudeSession

    const menu = M.claudeSessionCommands(chat)
    expect(menu).toEqual([
      {
        name: `mcp__${T}__code-review`,
        kind: 'command',
        kindUnspecified: true,
        description: 'CLI prompt'
      },
      {
        name: 'hc:only-prompt',
        kind: 'command',
        kindUnspecified: true,
        description: 'Uncontested prompt'
      },
      { name: `${T}:code-review`, kind: 'skill', description: 'D.', mcp: true }
    ])

    const md = async () => '---\nname: code-review\n---\nVerified skill body.\n'
    const skillRun = await M.withClaudeMcpSkill(
      chat,
      [{ type: 'text', text: `/${T}:code-review focus` }],
      undefined,
      md
    )
    expect(skillRun.clientComposed).toBe(true)
    expect(String(E.record(skillRun.content[0])?.text)).toContain('Verified skill body.')

    // Relocated wire alias selects the CLI MCP prompt; bare skill token keeps `(MCP)` as argument text.
    const aliasRun = await M.withClaudeMcpSkill(
      chat,
      [{ type: 'text', text: `/mcp__${T}__code-review focus` }],
      undefined,
      md
    )
    expect(aliasRun.clientComposed).toBe(false)
    for (const [text, expectedArg] of [
      [`/${T}:code-review (MCP) focus`, '(MCP) focus'],
      [`/${T}:code-review (MCP)`, '(MCP)']
    ] as const) {
      const argRun = await M.withClaudeMcpSkill(chat, [{ type: 'text', text }], undefined, md)
      expect(argRun.clientComposed).toBe(true)
      expect(String(E.record(argRun.content[0])?.text)).toContain(
        `Verified skill body.\n</mcp-skill>\n\n${expectedArg}`
      )
    }

    // If the skill stops being offered while the CLI prompt remains, bare skill drafts fail closed.
    await refreshed([http(T, 'pending')], { skills })
    expect(M.claudeSessionCommands(chat)?.map((row) => row.name)).toEqual([
      `mcp__${T}__code-review`,
      'hc:only-prompt',
      `${T}:`
    ])
    await expect(
      M.withClaudeMcpSkill(chat, [{ type: 'text', text: `/${T}:code-review focus` }], undefined, md)
    ).rejects.toBeInstanceOf(ClaudeDispatchContentError)
    await expect(
      M.withClaudeMcpSkill(
        chat,
        [{ type: 'text', text: `/${T}:code-review (MCP) focus` }],
        undefined,
        md
      )
    ).rejects.toBeInstanceOf(ClaudeDispatchContentError)
    const aliasAfterPending = await M.withClaudeMcpSkill(
      chat,
      [{ type: 'text', text: `/mcp__${T}__code-review focus` }],
      undefined,
      md
    )
    expect(aliasAfterPending.clientComposed).toBe(false)
  })

  it('keeps menu and dispatch ownership consistent when the wire alias is occupied', async () => {
    const skills = await refreshed([http(T)])
    const catalog = new ClaudeSlashCommandCatalog(undefined, {
      commands: [
        { name: `${T}:code-review (MCP)`, description: 'CLI prompt' },
        { name: `mcp__${T}__code-review`, description: 'Ordinary command' }
      ]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub fields.
    const chat = {
      ...sessionOf(
        skills,
        '2.1.248',
        connOf(async () => [http(T)])
      ),
      commands: catalog
    } as unknown as ClaudeSession

    // Alias is occupied by the ordinary command, so both Claude rows stay as-is and the resource skill yields.
    expect(M.claudeSessionCommands(chat)).toEqual([
      {
        name: `${T}:code-review`,
        kind: 'command',
        kindUnspecified: true,
        description: 'CLI prompt'
      },
      {
        name: `mcp__${T}__code-review`,
        kind: 'command',
        kindUnspecified: true,
        description: 'Ordinary command'
      }
    ])
    expect(
      skills.offerFor(`${T}:code-review`, catalog.commands, catalog.mcpPromptAliases)
    ).toBeUndefined()
    expect(
      skills.formerServerOf(`${T}:code-review`, catalog.commands, catalog.mcpPromptAliases)
    ).toBeUndefined()

    const md = async () => '---\nname: code-review\n---\nVerified skill body.\n'
    const run = await M.withClaudeMcpSkill(
      chat,
      [{ type: 'text', text: `/${T}:code-review focus` }],
      undefined,
      md
    )
    expect(run.clientComposed).toBe(false)
    const suffixedRun = await M.withClaudeMcpSkill(
      chat,
      [{ type: 'text', text: `/${T}:code-review (MCP) focus` }],
      undefined,
      md
    )
    expect(suffixedRun.clientComposed).toBe(false)

    // Even after the resource skill stops being offered, the CLI prompt row remains runnable.
    await refreshed([http(T, 'pending')], { skills })
    const afterPending = await M.withClaudeMcpSkill(
      chat,
      [{ type: 'text', text: `/${T}:code-review focus` }],
      undefined,
      md
    )
    expect(afterPending.clientComposed).toBe(false)
  })

  it('does not probe and hijack a bare CLI MCP prompt on send before a colliding skill is discovered', async () => {
    const probed: string[] = []
    const conn = connOf(async () => [stdio(T, 'dynamic', 'connected')])
    const catalog = new ClaudeSlashCommandCatalog(undefined, {
      commands: [{ name: `${T}:code-review (MCP)`, description: 'CLI prompt' }]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub fields.
    const chat = {
      ...sessionOf(undefined, '2.1.248', conn),
      commands: catalog
    } as unknown as ClaudeSession
    const list = async (s: McpSkillsServer) => (probed.push(s.name), listOf(s))
    const sync = (s = chat, o?: { probeStdioServer?: string }) =>
      M.refreshClaudeMcpSkills(s, { ...o, list })
    const md = async () => '---\nname: code-review\n---\nVerified skill body.\n'

    // The menu shows the CLI prompt at the bare token, so sending it runs the CLI prompt instead of probing stdio.
    expect(M.claudeSessionCommands(chat)?.map((row) => row.name)).toEqual([`${T}:code-review`])
    const run = await M.withClaudeMcpSkill(
      chat,
      [{ type: 'text', text: `/${T}:code-review focus` }],
      undefined,
      md,
      sync
    )
    expect(run.clientComposed).toBe(false)
    expect(probed).toEqual([])
  })

  it('recomputes the merged menu when an MCP prompt becomes a plain descriptor with identical row fields', async () => {
    const skills = await refreshed([http(T)])
    const catalog = new ClaudeSlashCommandCatalog(undefined, {
      commands: [{ name: `${T}:code-review (MCP)`, description: 'Review code' }]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub fields.
    const chat = {
      ...sessionOf(skills),
      commands: catalog
    } as unknown as ClaudeSession

    expect(M.claudeSessionCommands(chat)?.map((row) => row.name)).toEqual([
      `mcp__${T}__code-review`,
      `${T}:code-review`
    ])

    expect(
      catalog.observe({
        type: 'system',
        subtype: 'commands_changed',
        commands: [{ name: `${T}:code-review`, description: 'Review code' }]
      })
    ).toBe(true)

    expect(M.claudeSessionCommands(chat)).toEqual([
      {
        name: `${T}:code-review`,
        kind: 'command',
        kindUnspecified: true,
        description: 'Review code'
      }
    ])
  })

  it('keeps an unrelated tail CLI command owning its token after full-catalog adoptInitialization', async () => {
    const skills = await refreshed([http(T)])
    const filler = Array.from({ length: MAX_CLAUDE_COMMANDS - 2 }, (_, i) => `c${i}`)
    const catalog = new ClaudeSlashCommandCatalog({
      type: 'system',
      subtype: 'init',
      slash_commands: ['mcp__hc__check', ...filler, `${T}:code-review`],
      skills: []
    })
    catalog.adoptInitialization({
      commands: [
        { name: 'hc:check (MCP)', description: 'CLI prompt' },
        { name: 'mcp__hc__check', description: 'Ordinary command' },
        { name: `${T}:code-review`, description: 'Ordinary tail command' }
      ]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub fields.
    const chat = {
      ...sessionOf(skills),
      commands: catalog
    } as unknown as ClaudeSession

    expect(catalog.commands).toHaveLength(MAX_CLAUDE_COMMANDS)
    expect(catalog.commands?.at(-1)).toEqual({
      name: `${T}:code-review`,
      kind: 'command',
      description: 'Ordinary tail command'
    })
    expect(
      skills.offerFor(`${T}:code-review`, catalog.commands, catalog.mcpPromptAliases)
    ).toBeUndefined()
    const md = async () => '---\nname: code-review\n---\nVerified skill body.\n'
    const run = await M.withClaudeMcpSkill(
      chat,
      [{ type: 'text', text: `/${T}:code-review focus` }],
      undefined,
      md
    )
    expect(run.clientComposed).toBe(false)
  })
})
