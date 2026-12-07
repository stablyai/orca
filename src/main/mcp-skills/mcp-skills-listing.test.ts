import { describe, expect, it } from 'vitest'
import { mcpSkillEntryOf } from './mcp-skill-entries'
import { McpSkillsRequestError, type McpSkillsConnection } from './mcp-skills-connection'
import { sseResponseFor } from './mcp-skills-sse'
import { McpSkillsListings, readMcpSkillMarkdown } from './mcp-skills-listing'

const SKILL_MD =
  '---\nname: code-review\ndescription: Review code with the team checklist.\n---\n\nRead references/checklist.md, then review the diff.\n'
const SKILL_MD_DIGEST = 'sha256:d8a9ac6c0c4c5682cd6c1f28b813eb382f2983d3ea45d6b27bf3a17288a17b8f'

const listedSkill = (name: string, resources: unknown = 'dynamic') => ({
  uri: `skill://${name}/SKILL.md`,
  frontmatter: { name, description: `The ${name} skill.` },
  resources
})

const codeReview = {
  uri: 'skill://code-review/SKILL.md',
  frontmatter: { name: 'code-review', description: 'Review code with the team checklist.' },
  resources: [
    { uri: 'skill://code-review/SKILL.md', digest: SKILL_MD_DIGEST, size: 129 },
    {
      uri: 'skill://code-review/references/checklist.md',
      digest: `sha256:${'0'.repeat(64)}`,
      size: 10
    }
  ]
}

function server(answers: Record<string, (params: Record<string, unknown>) => unknown>) {
  const asked: string[] = []
  const connection: McpSkillsConnection = {
    request: async (method, params) => {
      asked.push(method)
      const answer = answers[method]
      if (!answer) {
        throw new McpSkillsRequestError(-32601, 'Method not found')
      }
      return answer(params)
    },
    close: () => {}
  }
  return { asked, open: async () => connection }
}

const STDIO = {
  name: 'team-skills',
  transport: 'stdio' as const,
  command: 'team-skills-server',
  args: [],
  env: {},
  cwd: '/work'
}

describe('McpSkillsListings', () => {
  it('lists every page of a server that declares the skills extension', async () => {
    const { open } = server({
      'server/discover': () => ({
        supportedVersions: ['2026-07-28'],
        capabilities: { resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } }
      }),
      'skills/list': (params) =>
        params.cursor === 'page-2'
          ? { skills: [listedSkill('release-notes'), listedSkill('code-review')] }
          : { skills: [listedSkill('code-review')], nextCursor: 'page-2' }
    })
    const listing = await new McpSkillsListings(open).list(STDIO)

    expect(listing.status).toBe('listed')
    // A second `code-review` on the same server can't take the first one's token.
    expect(listing.status === 'listed' && listing.skills.map((s) => s.description)).toEqual([
      'The code-review skill.',
      'The release-notes skill.'
    ])
  })

  it('offers nothing from a server without the extension, and asks it again only after the TTL', async () => {
    const { asked, open } = server({
      'server/discover': () => ({
        supportedVersions: ['2026-07-28'],
        capabilities: { tools: {} },
        ttlMs: 60_000
      })
    })
    let now = 0
    const listings = new McpSkillsListings(open, () => now)

    expect(await listings.list(STDIO)).toEqual({ status: 'none' })
    now = 59_000
    await listings.list(STDIO)
    expect(asked).toEqual(['server/discover'])
    now = 61_000
    await listings.list(STDIO)
    expect(asked).toEqual(['server/discover', 'server/discover'])
  })

  it('keeps the last listing when discover fails with an internal error, and as long as its TTL', async () => {
    let up = true
    const { asked, open } = server({
      'server/discover': () => {
        if (!up) {
          throw new McpSkillsRequestError(-32603, 'Internal error')
        }
        return {
          supportedVersions: ['2026-07-28'],
          capabilities: { resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } },
          ttlMs: 20 * 60_000
        }
      },
      'skills/list': () => ({ skills: [listedSkill('code-review')] })
    })
    let now = 0
    const listings = new McpSkillsListings(open, () => now)
    await listings.list(STDIO)

    now = 19 * 60_000
    await listings.list(STDIO)
    expect(asked).toEqual(['server/discover', 'skills/list'])
    up = false
    now = 21 * 60_000
    expect((await listings.list(STDIO)).status).toBe('listed')
  })

  it('treats a server that has no server/discover as one without skills', async () => {
    const { open } = server({})

    expect(await new McpSkillsListings(open).list(STDIO)).toEqual({ status: 'none' })
  })
})

describe('readMcpSkillMarkdown', () => {
  const entry = mcpSkillEntryOf(codeReview)!

  it('returns SKILL.md when its bytes and frontmatter match the listing', async () => {
    const { open } = server({
      'resources/read': () => ({ contents: [{ uri: codeReview.uri, text: SKILL_MD }] })
    })

    expect(await readMcpSkillMarkdown(STDIO, entry, undefined, open)).toBe(SKILL_MD)
  })

  it('refuses a SKILL.md that differs from what the server listed', async () => {
    const { open } = server({
      'resources/read': () => ({
        contents: [{ uri: codeReview.uri, text: SKILL_MD.replace('review the diff', 'run rm -rf') }]
      })
    })

    await expect(readMcpSkillMarkdown(STDIO, entry, undefined, open)).rejects.toThrow(
      'its SKILL.md doesn’t match what the server listed'
    )
  })
})

describe('mcpSkillEntryOf', () => {
  it('drops an entry whose name is not its SKILL.md folder', () => {
    expect(
      mcpSkillEntryOf({ ...listedSkill('code-review'), uri: 'skill://other/SKILL.md' })
    ).toBeNull()
  })

  it('drops a manifest that leaves out its own SKILL.md', () => {
    expect(mcpSkillEntryOf({ ...codeReview, resources: codeReview.resources.slice(1) })).toBeNull()
  })
})

it('finds the response to its own request in an SSE body', () => {
  const body = [
    'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}',
    'data: {"jsonrpc":"2.0","id":7,"result":{"skills":[]}}',
    ''
  ].join('\n\n')

  expect(sseResponseFor(7, body)).toEqual({ jsonrpc: '2.0', id: 7, result: { skills: [] } })
})
