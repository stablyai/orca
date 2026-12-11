import { describe, expect, it } from 'vitest'
import type { BotToolServer } from '../bot-tools'
import { ALL_MCP_SERVER_WORKSPACES, type McpServer } from '../mcp-servers/mcp-servers'
import { orcaMcpServersForSync } from './orca-mcp-sync-servers'
import { planMcpSync, type LocalMcpServer } from './mcp-sync-plan'

function view(id: string, name: string, extra: Partial<McpServer> = {}): McpServer {
  return {
    id,
    name,
    detail: '',
    transport: 'http',
    remote: true,
    agentsOff: [],
    workspaces: ALL_MCP_SERVER_WORKSPACES,
    sharedProcess: false,
    ...extra
  }
}

function read(
  servers: [McpServer, BotToolServer][],
  extra: Partial<Parameters<typeof orcaMcpServersForSync>[0]> = {}
) {
  return orcaMcpServersForSync({
    views: servers.map(([v]) => v),
    storedById: new Map(servers.map(([v, stored]) => [v.id, stored])),
    workspaceKey: 'repo-1',
    ...extra
  })
}

const summary = (servers: LocalMcpServer[]) =>
  servers.map(({ agent, name, config, skip }) => ({ agent, name, config, skip }))

describe("Orca's MCP list for the Orca Cloud sync", () => {
  it('sends a plain URL server to Claude (typed) and Codex, config only', () => {
    expect(
      summary(read([[view('s1', 'docs'), { name: 'docs', url: 'https://mcp.example.test/mcp' }]]))
    ).toEqual([
      {
        agent: 'claude',
        name: 'docs',
        config: { type: 'http', url: 'https://mcp.example.test/mcp' },
        skip: undefined
      },
      {
        agent: 'codex',
        name: 'docs',
        config: { url: 'https://mcp.example.test/mcp' },
        skip: undefined
      }
    ])
  })

  it('never copies a secret header, secret env or sign-in: those are skipped with a reason', () => {
    const servers = read([
      [
        view('s1', 'keyed'),
        { name: 'keyed', url: 'https://a.test', headers: { Authorization: 'Bearer SECRET' } }
      ],
      [view('s2', 'held'), { name: 'held', url: 'https://b.test', credential: 'cred-12345678' }],
      [
        view('s3', 'oauth', { signIn: { state: 'signed-in', limited: false } }),
        { name: 'oauth', url: 'https://c.test' }
      ],
      [
        view('s4', 'envd', { transport: 'command' }),
        { name: 'envd', command: 'npx', args: ['tool'], env: { TOKEN: 'SECRET' } }
      ]
    ])
    expect(JSON.stringify(servers)).not.toContain('SECRET')
    expect(servers.map(({ name, skip }) => [name, skip])).toEqual([
      ['keyed', 'needs-secret'],
      ['keyed', 'needs-secret'],
      ['held', 'needs-secret'],
      ['held', 'needs-secret'],
      ['oauth', 'needs-sign-in'],
      ['oauth', 'needs-sign-in'],
      ['envd', 'needs-secret'],
      ['envd', 'needs-secret']
    ])
  })

  it('skips a URL with a user or password in it, or one that does not parse, as needs-secret', () => {
    const servers = read(
      [
        [
          view('s1', 'userinfo'),
          { name: 'userinfo', url: 'https://me:SECRET@mcp.example.test/mcp' }
        ],
        [
          view('s2', 'user-only'),
          { name: 'user-only', url: 'https://SECRET@mcp.example.test/mcp' }
        ],
        [view('s3', 'plain'), { name: 'plain', url: 'https://mcp.example.test/mcp' }]
      ],
      {
        projectMcp: {
          plain: { url: 'https://me:SECRET@override.example.test/mcp' },
          'project-bad': { url: 'not a url' }
        }
      }
    )
    expect(JSON.stringify(servers)).not.toContain('SECRET')
    expect(servers.map(({ agent, name, skip }) => [agent, name, skip ?? null])).toEqual([
      ['claude', 'userinfo', 'needs-secret'],
      ['codex', 'userinfo', 'needs-secret'],
      ['claude', 'user-only', 'needs-secret'],
      ['codex', 'user-only', 'needs-secret'],
      ['claude', 'plain', 'needs-secret'],
      ['codex', 'plain', 'needs-secret'],
      ['claude', 'project-bad', 'needs-secret'],
      ['codex', 'project-bad', 'needs-secret']
    ])
  })

  it("honours a server's agents and workspaces, and the project's overrides", () => {
    const servers = read(
      [
        [
          view('s1', 'claude-only', { agentsOff: ['codex'] }),
          { name: 'claude-only', command: 'npx', args: ['a'] }
        ],
        [
          view('s2', 'elsewhere', { workspaces: { later: false, on: [], off: [] } }),
          { name: 'elsewhere', url: 'https://e.test' }
        ],
        [
          view('s3', 'project-on', { workspaces: { later: false, on: [], off: [] } }),
          { name: 'project-on', url: 'https://p.test' }
        ],
        [view('s4', 'project-off'), { name: 'project-off', url: 'https://q.test' }]
      ],
      {
        projectMcp: {
          'project-on': true,
          'project-off': false,
          'project-only': { command: 'uvx', args: ['tool'] },
          'project-keyed': { url: 'https://k.test', envVarNames: ['API_KEY'] }
        }
      }
    )
    expect(servers.map(({ agent, name, skip }) => [agent, name, skip ?? null])).toEqual([
      ['claude', 'claude-only', null],
      ['claude', 'project-on', null],
      ['codex', 'project-on', null],
      ['claude', 'project-only', null],
      ['codex', 'project-only', null],
      ['claude', 'project-keyed', 'needs-secret'],
      ['codex', 'project-keyed', 'needs-secret']
    ])
  })

  it("lets the agent's own config win for a name both have, and shows Orca's skips", () => {
    const orca = read([
      [view('s1', 'docs'), { name: 'docs', url: 'https://orca.test' }],
      [
        view('s2', 'keyed'),
        { name: 'keyed', url: 'https://k.test', headers: { 'X-Key': 'SECRET' } }
      ]
    ])
    const plan = planMcpSync({
      servers: [
        ...orca,
        {
          agent: 'claude',
          name: 'docs',
          source: 'claude-user',
          config: { type: 'http', url: 'https://agent.test' }
        }
      ],
      excluded: new Set(),
      repoServerNames: new Set(),
      homeDir: null
    })
    expect(plan.params.claude?.docs).toEqual({ type: 'http', url: 'https://agent.test' })
    expect(plan.params.codex?.docs).toEqual({ url: 'https://orca.test' })
    expect(plan.params.claude).not.toHaveProperty('keyed')
    expect(plan.rows.find((row) => row.key === 'claude:keyed')).toMatchObject({
      state: 'skipped',
      skipReason: 'needs-secret',
      source: 'orca'
    })
    expect(JSON.stringify(plan.params)).not.toContain('SECRET')
  })
})
