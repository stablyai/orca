import { describe, expect, it } from 'vitest'
import {
  MAX_SKILL_MD_BYTES,
  McpSkillVerificationError,
  mcpSkillEntryOf,
  verifiedSkillMarkdown
} from './mcp-skill-entries'
import {
  httpSkillsConnection,
  McpSkillsRequestError,
  type McpSkillsConnection
} from './mcp-skills-client'
import { McpSkillsListings, readMcpSkillMarkdown } from './mcp-skills-listing'
import { sseAnswer } from './mcp-skills-sse'

const SKILL_MD =
  '---\nname: code-review\ndescription: Review code with the team checklist.\n---\n\nRead references/checklist.md, then review the diff.\n'
const SKILL_MD_DIGEST = 'sha256:d8a9ac6c0c4c5682cd6c1f28b813eb382f2983d3ea45d6b27bf3a17288a17b8f'
const ZERO_DIGEST = `sha256:${'0'.repeat(64)}`
const listedSkill = (name: string, uri = `skill://${name}/SKILL.md`) => ({
  uri,
  frontmatter: { name, description: `The ${name} skill.` },
  resources: 'dynamic'
})
const codeReview = {
  uri: 'skill://code-review/SKILL.md',
  frontmatter: { name: 'code-review', description: 'Review code with the team checklist.' },
  resources: [
    { uri: 'skill://code-review/SKILL.md', digest: SKILL_MD_DIGEST, size: 129 },
    { uri: 'skill://code-review/references/checklist.md', digest: ZERO_DIGEST, size: 10 }
  ]
}
const HTTP = {
  name: 'http-skills',
  transport: 'http' as const,
  url: 'http://localhost/mcp',
  headers: {}
}

function mockServer(answers: Record<string, (params: Record<string, unknown>) => unknown>) {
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

describe('MCP skills manifest & listing invariants', () => {
  it('validates entry invariants and rejects mismatched folders, missing SKILL.md, or root escapes', () => {
    expect(mcpSkillEntryOf(listedSkill('code-review', 'skill://other/SKILL.md'))).toBeNull()
    expect(mcpSkillEntryOf({ ...codeReview, resources: codeReview.resources.slice(1) })).toBeNull()
    const withResource = (uri: string) => ({
      ...codeReview,
      resources: [codeReview.resources[0], { uri, digest: ZERO_DIGEST, size: 10 }]
    })
    expect(mcpSkillEntryOf(withResource('skill://other/secret.md'))).toBeNull()
    expect(mcpSkillEntryOf(withResource('skill://code-review/%2e%2e/secret.md'))).toBeNull()
    expect(
      mcpSkillEntryOf({
        ...listedSkill('huge'),
        frontmatter: { name: 'huge', description: 'ok', pad: 'a'.repeat(33_000) }
      })
    ).toBeNull()
    expect(mcpSkillEntryOf(codeReview)?.name).toBe('code-review')
  })

  it('verifies SKILL.md digest, frontmatter, and size bounds and rejects tampering', async () => {
    const entry = mcpSkillEntryOf(codeReview)!
    const read = (text: string) =>
      readMcpSkillMarkdown(
        HTTP,
        entry,
        undefined,
        mockServer({ 'resources/read': () => ({ contents: [{ uri: codeReview.uri, text }] }) }).open
      )
    expect(await read(SKILL_MD)).toBe(SKILL_MD)
    await expect(read(SKILL_MD.replace('review the diff', 'run rm -rf'))).rejects.toBeInstanceOf(
      McpSkillVerificationError
    )
    const dyn = mcpSkillEntryOf(listedSkill('big'))!
    expect(() => verifiedSkillMarkdown(dyn, new Uint8Array(MAX_SKILL_MD_BYTES + 1))).toThrow(
      McpSkillVerificationError
    )
    const hugeFm = Buffer.from(`---\nname: big\npad: ${'a'.repeat(33_000)}\n---\nbody`, 'utf8')
    expect(() => verifiedSkillMarkdown(dyn, hugeFm)).toThrow(McpSkillVerificationError)
  })

  it('paginates skills/list, keeps same-named distinct URIs, guards cursor loops, and respects TTL', async () => {
    let now = 0
    const billing = listedSkill('refunds', 'skill://acme/billing/refunds/SKILL.md')
    const support = listedSkill('refunds', 'skill://acme/support/refunds/SKILL.md')
    const { asked, open } = mockServer({
      'server/discover': () => ({
        supportedVersions: ['2026-07-28'],
        capabilities: { resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } },
        ttlMs: 60_000
      }),
      'skills/list': (params) =>
        params.cursor === 'p2'
          ? { skills: [support, billing], nextCursor: 'p2' }
          : { skills: [billing], nextCursor: 'p2' }
    })
    const listings = new McpSkillsListings(open, () => now)
    const first = await listings.list(HTTP)
    expect(first.status === 'listed' && first.skills.map((s) => s.uri)).toEqual([
      billing.uri,
      support.uri
    ])
    now = 59_000
    await listings.list(HTTP)
    expect(asked).toEqual(['server/discover', 'skills/list', 'skills/list'])
    now = 61_000
    await listings.list(HTTP)
    expect(asked).toHaveLength(6)
  })

  it('caches legacy/no-skills servers across workspaces until invalidated, not on a timer', async () => {
    let now = 0
    const stdio = (cwd: string) =>
      ({
        name: 'legacy-stdio',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', 'mcp-tool'],
        env: { TOKEN: 'x' },
        cwd
      }) as const
    const legacy = mockServer({})
    const listings = new McpSkillsListings(legacy.open, () => now)
    expect(await listings.list(stdio('/work-a'))).toEqual({ status: 'none' })
    now = 10_000_000_000
    expect(await listings.list(stdio('/work-b'))).toEqual({ status: 'none' })
    expect(legacy.asked).toEqual(['server/discover'])
    listings.invalidateServer('legacy-stdio')
    expect(await listings.list(stdio('/work-b'))).toEqual({ status: 'none' })
    expect(legacy.asked).toEqual(['server/discover', 'server/discover'])
  })

  it('declares skills capability, validates HTTP JSON-RPC framing, and parses split-CRLF SSE', async () => {
    let sentBody = ''
    const ask = (body: string, contentType = 'application/json', status = 200) =>
      httpSkillsConnection(HTTP, async (_url, init) => {
        sentBody = String(init?.body ?? '')
        return new Response(body, { status, headers: { 'content-type': contentType } })
      }).request('skills/list', {}, new AbortController().signal)

    await expect(ask('{"jsonrpc":"2.0","id":1,"result":{"ok":1}}')).resolves.toEqual({ ok: 1 })
    const caps = JSON.parse(sentBody).params._meta['io.modelcontextprotocol/clientCapabilities']
    expect(caps).toEqual({ extensions: { 'io.modelcontextprotocol/skills': {} } })
    await expect(ask('{"jsonrpc":"2.0","id":2,"result":{}}')).rejects.toBeInstanceOf(
      McpSkillsRequestError
    )
    await expect(ask('{"error":"bad"}', 'application/json', 503)).rejects.toBeInstanceOf(
      McpSkillsRequestError
    )

    const enc = new TextEncoder()
    const chunks = [
      'data: {"jsonrpc":"2.0","id":9,"result":{}}\r\n\r\n',
      'data: {"jsonrpc":"2.0","id":3,"result":{"ok":true}}\r',
      '\n\r\n'
    ]
    const stream = new Response(
      new ReadableStream({ start: (c) => chunks.forEach((s) => c.enqueue(enc.encode(s))) })
    )
    expect((await sseAnswer(stream, 3, 1024))?.result).toEqual({ ok: true })
  })
})
