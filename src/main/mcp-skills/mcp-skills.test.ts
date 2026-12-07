import { describe, expect, it } from 'vitest'
import { MAX_SKILL_MD_BYTES, mcpSkillEntryOf, verifiedSkillMarkdown } from './mcp-skill-entries'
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
const STDIO = {
  name: 'team-skills',
  transport: 'stdio' as const,
  command: 'team-skills-server',
  args: [],
  env: {},
  cwd: '/work'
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
    expect(mcpSkillEntryOf(codeReview)?.name).toBe('code-review')
  })

  it('verifies SKILL.md digest, frontmatter, and size bounds and rejects tampering', async () => {
    const entry = mcpSkillEntryOf(codeReview)!
    const valid = mockServer({
      'resources/read': () => ({ contents: [{ uri: codeReview.uri, text: SKILL_MD }] })
    })
    expect(await readMcpSkillMarkdown(STDIO, entry, undefined, valid.open)).toBe(SKILL_MD)

    const tampered = mockServer({
      'resources/read': () => ({
        contents: [{ uri: codeReview.uri, text: SKILL_MD.replace('review the diff', 'run rm -rf') }]
      })
    })
    await expect(readMcpSkillMarkdown(STDIO, entry, undefined, tampered.open)).rejects.toThrow(
      'its SKILL.md doesn’t match what the server listed'
    )
    const dyn = mcpSkillEntryOf(listedSkill('big'))!
    expect(() => verifiedSkillMarkdown(dyn, new Uint8Array(MAX_SKILL_MD_BYTES + 1))).toThrow(
      '256 KiB'
    )
    const hugeFm = Buffer.from(`---\nname: big\npad: ${'a'.repeat(33_000)}\n---\nbody`, 'utf8')
    expect(() => verifiedSkillMarkdown(dyn, hugeFm)).toThrow('32 KiB')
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
    const first = await listings.list(STDIO)
    expect(first.status === 'listed' && first.skills.map((s) => s.uri)).toEqual([
      billing.uri,
      support.uri
    ])
    now = 59_000
    await listings.list(STDIO)
    expect(asked).toEqual(['server/discover', 'skills/list', 'skills/list'])
    now = 61_000
    await listings.list(STDIO)
    expect(asked).toHaveLength(6)
  })

  it('caches pre-2026-07-28 JSON-RPC and HTTP 405 servers as none for the long TTL', async () => {
    let now = 0
    const rpcLegacy = mockServer({})
    const listings = new McpSkillsListings(rpcLegacy.open, () => now)
    expect(await listings.list(HTTP)).toEqual({ status: 'none' })
    now = 120_000
    expect(await listings.list(HTTP)).toEqual({ status: 'none' })
    expect(rpcLegacy.asked).toEqual(['server/discover'])

    let httpCalls = 0
    const httpLegacy = new McpSkillsListings(
      async () =>
        httpSkillsConnection(HTTP, async () => {
          httpCalls += 1
          return new Response('Method Not Allowed', { status: 405 })
        }),
      () => now
    )
    expect(await httpLegacy.list(HTTP)).toEqual({ status: 'none' })
    now = 240_000
    expect(await httpLegacy.list(HTTP)).toEqual({ status: 'none' })
    expect(httpCalls).toBe(1)
  })

  it('enforces redirect error, JSON-RPC response framing on HTTP, and split-CRLF SSE streams', async () => {
    let seenRedirect: RequestRedirect | undefined
    const ask = (body: string, contentType = 'application/json', status = 200) =>
      httpSkillsConnection(HTTP, async (_url, init) => {
        seenRedirect = init?.redirect
        return new Response(body, { status, headers: { 'content-type': contentType } })
      }).request('skills/list', {}, new AbortController().signal)

    await expect(ask('{"jsonrpc":"2.0","id":1,"result":{"ok":1}}')).resolves.toEqual({ ok: 1 })
    expect(seenRedirect).toBe('error')
    await expect(ask('{"jsonrpc":"2.0","id":2,"result":{}}')).rejects.toBeInstanceOf(
      McpSkillsRequestError
    )
    await expect(ask('{"error":"bad"}', 'application/json', 503)).rejects.toBeInstanceOf(
      McpSkillsRequestError
    )

    const enc = new TextEncoder()
    const stream = new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(enc.encode('data: {"jsonrpc":"2.0","id":9,"result":{}}\r\n\r\n'))
          c.enqueue(enc.encode('data: {"jsonrpc":"2.0","id":3,"result":{"ok":true}}\r'))
          c.enqueue(enc.encode('\n\r\n'))
        }
      })
    )
    expect(await sseAnswer(stream, 3, 1024)).toEqual({
      jsonrpc: '2.0',
      id: 3,
      result: { ok: true }
    })
  })
})
