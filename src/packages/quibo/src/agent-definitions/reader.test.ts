import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readAgentDefinitions } from './reader'

const AGENT = '---\nname: coder\nskills: [ship, gone]\nmcpServers:\n  - db\n---\nWrite code.\n'

describe('agent definition reader boundaries', () => {
  let base = ''
  let root = ''
  const put = (path: string, content: string): void => {
    mkdirSync(dirname(join(base, path)), { recursive: true })
    writeFileSync(join(base, path), content)
  }

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'quibo-agents-'))
    root = join(base, 'project')
    put('project/.claude/agents/coder.md', AGENT)
    put('project/.claude/skills/ship/SKILL.md', '---\nname: ship\n---\nShip it.')
    put(
      'project/.mcp.json',
      '{"mcpServers":{"db":{"command":"psql","env":{"PGPASSWORD":"s3cretvalue"}}}}'
    )
    put('outside/stolen.md', 'OUTSIDE-CONTENT')
    put('project/.env', 'ENV-CONTENT')
    put('project/.claude/settings.local.json', '{"mcpServers":{"LOCAL-CONTENT":{}}}')
    put('project/workspace.local.json', '{"mcpServers":{"HUBLOCAL-CONTENT":{}}}')
  })

  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('lists definitions with resolved skills and value-free MCP servers', async () => {
    const result = await readAgentDefinitions({ root })
    expect(result.problems).toEqual([])
    expect(result.agents).toMatchObject([
      {
        name: 'coder',
        path: '.claude/agents/coder.md',
        prompt: 'Write code.',
        tools: null,
        skills: [
          { name: 'ship', path: '.claude/skills/ship/SKILL.md' },
          { name: 'gone', path: null }
        ],
        mcpServers: [{ name: 'db', server: { command: 'psql', envKeys: ['PGPASSWORD'] } }]
      }
    ])
    expect(JSON.stringify(result)).not.toContain('s3cretvalue')
  })

  it('never reads outside the root or from secret files', async () => {
    const agents = join(root, '.claude', 'agents')
    symlinkSync(join(base, 'outside', 'stolen.md'), join(agents, 'escape.md'))
    symlinkSync(join(root, '.env'), join(agents, 'env.md'))
    symlinkSync(join(base, 'outside'), join(root, 'linked'), 'junction')
    const result = await readAgentDefinitions({
      root,
      paths: {
        definitions: [
          '.claude/agents/*.md',
          '../outside/*.md',
          join(base, 'outside', '*.md'),
          'linked/*.md',
          '.env*'
        ],
        mcp: ['.claude/*.json', 'workspace.local.json', '../outside/stolen.md']
      }
    })
    const output = JSON.stringify(result)
    for (const content of ['OUTSIDE-CONTENT', 'ENV-CONTENT', 'LOCAL-CONTENT', 'HUBLOCAL-CONTENT']) {
      expect(output).not.toContain(content)
    }
    expect(result.agents.map((agent) => agent.path)).toEqual(['.claude/agents/coder.md'])
  })

  it('reports a broken file without quoting it', async () => {
    put('project/.claude/agents/broken.md', '---\nname: "s3cretvalue\n---\nbody')
    put('project/.mcp.json', '{"mcpServers": s3cretvalue')
    const result = await readAgentDefinitions({ root })
    expect(result.problems.map((problem) => problem.path).sort()).toEqual([
      '.claude/agents/broken.md',
      '.mcp.json'
    ])
    expect(JSON.stringify(result)).not.toContain('s3cretvalue')
  })
})
