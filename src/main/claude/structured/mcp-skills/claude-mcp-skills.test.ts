import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { MCP_SKILL_NOTICES } from '../../../../shared/native-chat/input/composer/native-chat-reported-skill'
import * as E from '../../../mcp-skills/mcp-skill-entries'
import type { McpSkillsServer } from '../../../mcp-skills/mcp-skills-client'
import type { McpSkillsListing } from '../../../mcp-skills/mcp-skills-listing'
import type { ClaudeMcpOAuthEntry } from '../../../rate-limits/providers/claude/claude-oauth-credentials'
import { toClaudeTrustKey } from '../../configuration/claude-folder-trust-file'
import * as managed from '../../configuration/claude-managed-settings-file'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeMcpControls } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { claudeMcpToolIndex } from '../mcp-apps/claude-mcp-tool-index'
import { dispatchClaudeTurn } from '../dispatch/claude-structured-dispatch'
import { typedByOf } from '../../../runtime/rpc/callers/rpc-caller-typed-by'
import { listClaudeToolSkills } from './claude-mcp-skill-tools'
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
const signed = {
  type: 'http' as const,
  url: 'http://127.0.0.1/x',
  headers: { Authorization: 'Bearer t' }
}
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
type Src = S.ClaudeMcpSkillsSources
type Opts = Partial<
  Pick<Src, 'launch' | 'list' | 'resolveStdio' | 'probeStdioServer' | 'listThroughClaude'>
> & {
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
    oauthMetadata: async () => ({
      planType: opts.planType,
      mcpOAuthServers: opts.mcpOAuthServers ?? []
    }),
    listThroughClaude: opts.listThroughClaude,
    launch: opts.launch,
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
      [http(T, 'connected', 'user'), srv(PLUG, signed, 'connected', 'plugin')],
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

    await new S.ClaudeMcpSkills().refresh({
      status: async () => statuses,
      settings: async () => NP,
      account: async () => PRO,
      oauthMetadata: async () => {
        throw new Error('unavailable')
      },
      list
    })
    expect(probed).toEqual(['explicit-auth', 'explicit-auth'])
    const rows = skills.withRows([]) ?? []
    expect(rows.find((row) => row.name === 'home-assistant:')?.unavailableReason).toBe(
      MCP_SKILL_NOTICES.signInNotShared
    )
  })

  it('never probes a server whose headersHelper Claude omits from its status', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'claude-mcp-')))
    const cwd = join(root, 'app')
    const file = join(root, 'managed-mcp.json')
    using _path = vi.spyOn(managed, 'claudeManagedMcpFile').mockReturnValue(file)
    const open = { type: 'http' as const, url: 'http://127.0.0.1/x' }
    const helper = { ...open, headersHelper: 'ignored' }
    const save = (path: string, value: unknown) => writeFile(path, JSON.stringify(value))
    try {
      await mkdir(join(root, '.git'))
      await mkdir(cwd)
      const key = toClaudeTrustKey(root, process.platform === 'win32' ? 'win32' : 'posix')
      await save(join(root, '.claude.json'), {
        mcpServers: { user: helper, shared: helper },
        projects: { [key]: { mcpServers: { local: helper } } }
      })
      await save(join(root, '.mcp.json'), { mcpServers: { parent: helper, shared: helper } })
      await save(join(cwd, '.mcp.json'), { mcpServers: { project: helper, shared: open } })
      await save(file, {
        mcpServers: { enterprise: helper, stream: { ...open, type: 'streamable-http' } }
      })
      const pluginDir = join(root, 'plugin')
      await mkdir(join(pluginDir, '.claude-plugin'), { recursive: true })
      await save(join(pluginDir, '.mcp.json'), {
        protected: helper,
        public: open,
        override: open,
        'legacy-helper': helper,
        'dynamic-public': open,
        'legacy-public': open
      })
      await save(join(pluginDir, '.claude-plugin', 'plugin.json'), {
        mcpServers: { override: helper }
      })
      const plugin = (name: string) => ({
        ...http(`plugin:kit:${name}`, 'connected', 'plugin'),
        scope: 'dynamic',
        pluginDir
      })
      const probed: string[] = []
      const list = async (s: McpSkillsServer): Promise<McpSkillsListing> => {
        probed.push(s.transport === 'http' && s.headers.Authorization ? 'signed' : s.name)
        return { status: 'none' }
      }
      const skills = await refreshed(
        [
          http('user', 'connected', 'user'),
          http('local', 'connected', 'local'),
          http('parent', 'connected', 'project'),
          http('project', 'connected', 'project'),
          http('shared', 'connected', 'project'),
          http('enterprise', 'connected', 'enterprise'),
          http('stream', 'connected', 'enterprise'),
          http('policy', 'connected', 'managed'),
          http('dynamic', 'connected', 'dynamic'),
          plugin('protected'),
          plugin('public'),
          plugin('override'),
          { ...srv('plugin:kit:legacy-helper', open), scope: 'dynamic' },
          { ...srv('plugin:kit:dynamic-public', open), scope: 'dynamic' },
          srv('plugin:kit:legacy-public', open, 'connected', 'plugin'),
          http(PLUG, 'connected', 'plugin'),
          srv('user', signed, 'connected', 'user')
        ],
        {
          launch: {
            cwd,
            env: { CLAUDE_CONFIG_DIR: root },
            mcpServers: { dynamic: helper },
            plugins: [{ name: 'kit', path: pluginDir }]
          },
          list
        }
      )
      await save(join(pluginDir, '.mcp.json'), { protected: open })
      await refreshed([plugin('protected')], { skills, list })
      expect(probed.toSorted()).toEqual([
        'plugin:kit:dynamic-public',
        'plugin:kit:legacy-public',
        'plugin:kit:public',
        'policy',
        'shared',
        'signed',
        'stream'
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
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
})

it('blocks shared reads and binds the personal grant, server config and skill', async () => {
  const server = {
    ...http(T, 'connected', 'user'),
    tools: ['list_skills', 'get_skill'].map((name) => ({ name, annotations: { readOnly: true } }))
  }
  const grant = 'mcp__team-skills__list_skills'
  const disclosed: unknown[] = []
  const mcp: ClaudeMcpControls = {
    status: async () => [server],
    reconnect: async () => {},
    toggle: async () => {},
    authenticate: async () => ({}),
    submitOAuthCallbackUrl: async () => {},
    readResource: async () => ({}),
    callTool: async (tool, args) => {
      if (tool !== grant) {
        disclosed.push(args)
      }
      const text =
        tool === grant
          ? '{"skills":[{"name":"check","description":"D."}]}'
          : '---\nname: different\ndescription: D.\n---\nBody'
      return { content: [{ type: 'text', text }] }
    }
  }
  await claudeMcpToolIndex(mcp).refresh()
  const list = (source: string, rule = grant) =>
    listClaudeToolSkills(mcp, server, pol({ permissions: { allow: [rule] } }, source), () => true)
  expect(await list('flagSettings')).toBeNull()
  expect(await list('projectSettings')).toBeNull()
  expect(await list('userSettings', 'mcp__team-skills__*')).toBeNull()
  const offer = await list('userSettings')
  const skills = await refreshed([server], {
    mcpOAuthServers: [{ name: T, url: 'http://127.0.0.1/team-skills' }],
    listThroughClaude: async () => offer
  })
  const typedBy = typedByOf({
    caller: { kind: 'paired-device', deviceId: 'guest' },
    callerScope: { kind: 'bot-share', botId: 'bot', accountId: 'guest' },
    runtime: { parts: { host: { pairedDeviceAccount: () => null }, bots: {} } }
  })
  const session = Object.assign(sessionOf(skills), {
    dispatchWaiters: [],
    connection: { send: async (_: unknown, prepare: () => Promise<void>) => prepare() }
  })
  const result = await dispatchClaudeTurn(session, {
    body: {
      kind: 'message',
      role: 'user',
      typedBy,
      blocks: [{ type: 'text', text: '/team-skills:check' }]
    }
  })
  expect(disclosed).toEqual([])
  expect(result).toMatchObject({ state: 'rejected', rejection: { kind: 'providerRejected' } })
  const read = () => offer!.readThroughClaude(offer!.skills[0]!)
  await expect(read()).rejects.toBeInstanceOf(E.McpSkillVerificationError)
  server.config = {
    type: 'http',
    url: 'http://127.0.0.1/team-skills',
    headers: { Example: 'changed' }
  }
  await expect(read()).rejects.toThrow('Claude no longer offers the same skill tools.')
})
