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
const HTTP = { name: 'skills', transport: 'http' as const, url: 'http://x/mcp', headers: {} }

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
    const withRes = (uri: string) => ({
      ...codeReview,
      resources: [codeReview.resources[0], { uri, digest: ZERO_DIGEST, size: 10 }]
    })
    const bigFm = { name: 'huge', description: 'ok', pad: 'a'.repeat(33_000) }
    for (const bad of [
      listedSkill('code-review', 'skill://other/SKILL.md'),
      { ...codeReview, resources: codeReview.resources.slice(1) },
      withRes('skill://other/secret.md'),
      withRes('skill://code-review/%2e%2e/secret.md'),
      { ...listedSkill('huge'), frontmatter: bigFm }
    ]) {
      expect(mcpSkillEntryOf(bad)).toBeNull()
    }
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
    const tampered = SKILL_MD.replace('review the diff', 'run rm -rf')
    await expect(read(tampered)).rejects.toBeInstanceOf(McpSkillVerificationError)
    const dyn = mcpSkillEntryOf(listedSkill('big'))!
    const tooBig = new Uint8Array(MAX_SKILL_MD_BYTES + 1)
    expect(() => verifiedSkillMarkdown(dyn, tooBig)).toThrow(McpSkillVerificationError)
    const fm = `---\nname: big\ndescription: The big skill.\npad: ${'界'.repeat(12_000)}\n---\nbody`
    expect(() => verifiedSkillMarkdown(dyn, Buffer.from(fm, 'utf8'))).toThrow(
      new McpSkillVerificationError('its SKILL.md frontmatter exceeds the 32 KiB size limit')
    )
  })

  it('declares skills capability, validates HTTP JSON-RPC framing, and parses split-CRLF SSE', async () => {
    let sentBody = ''
    const ask = (body: string, status = 200) =>
      httpSkillsConnection(HTTP, async (_url, init) => {
        sentBody = String(init?.body ?? '')
        return new Response(body, { status, headers: { 'content-type': 'application/json' } })
      }).request('skills/list', {}, new AbortController().signal)

    await expect(ask('{"jsonrpc":"2.0","id":1,"result":{"ok":1}}')).resolves.toEqual({ ok: 1 })
    const caps = JSON.parse(sentBody).params._meta['io.modelcontextprotocol/clientCapabilities']
    expect(caps).toEqual({ extensions: { 'io.modelcontextprotocol/skills': {} } })
    await expect(ask('{"jsonrpc":"2.0","id":2,"result":{}}')).rejects.toThrow(McpSkillsRequestError)
    const err400 = '{"jsonrpc":"2.0","id":1,"error":{"code":-32600,"message":"bad"}}'
    await expect(ask(err400, 400)).rejects.toMatchObject({ code: -32600, httpStatus: 400 })
    await expect(ask('{"error":"bad"}', 503)).rejects.toBeInstanceOf(McpSkillsRequestError)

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
  it('reserves live capacity ahead of background probes, withdraws aborted queued work, and promotes joined live requests', async () => {
    const started: string[] = []
    const gates = new Map<string, () => void>()
    const listings = new McpSkillsListings(async (server) => {
      started.push(server.name)
      await new Promise<void>((resolve) => {
        gates.set(server.name, resolve)
      })
      return {
        request: async () => ({
          supportedVersions: ['2026-07-28'],
          capabilities: { resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } }
        }),
        close: () => {}
      }
    })
    const srv = (name: string) => ({ ...HTTP, name })

    const bg1 = listings.list(srv('bg1'), { priority: 'background' })
    const bg2 = listings.list(srv('bg2'), { priority: 'background' })
    const abortQueued = new AbortController()
    const bgAborted = listings.list(srv('bg-aborted'), {
      priority: 'background',
      signal: abortQueued.signal
    })
    const bgPromoted = listings.list(srv('bg-promoted'), { priority: 'background' })

    // Only 2 background probes run concurrently; bg-aborted and bg-promoted stay queued.
    expect(started).toEqual(['bg1', 'bg2'])

    // Live request runs immediately using reserved capacity without waiting for background slots.
    const live1 = listings.list(srv('live1'), { priority: 'live' })
    expect(started).toEqual(['bg1', 'bg2', 'live1'])

    // Aborting a queued background probe withdraws it so open() is never invoked.
    abortQueued.abort()
    expect(await bgAborted).toEqual({ status: 'none' })

    // A live caller joining a queued background probe promotes it ahead of the queue.
    const promotedJoin = listings.list(srv('bg-promoted'), { priority: 'live' })
    expect(started).toEqual(['bg1', 'bg2', 'live1', 'bg-promoted'])

    gates.get('bg1')!()
    gates.get('bg2')!()
    gates.get('live1')!()
    gates.get('bg-promoted')!()
    await Promise.all([bg1, bg2, bgPromoted, live1, promotedJoin])
    expect(started).not.toContain('bg-aborted')
  })

  it('keeps shared queued background probes alive until all background callers abort', async () => {
    const started: string[] = []
    const gates = new Map<string, () => void>()
    const listings = new McpSkillsListings(async (server) => {
      started.push(server.name)
      await new Promise<void>((resolve) => {
        gates.set(server.name, resolve)
      })
      return {
        request: async (method) =>
          method === 'server/discover'
            ? {
                supportedVersions: ['2026-07-28'],
                capabilities: {
                  resources: {},
                  extensions: { 'io.modelcontextprotocol/skills': {} }
                }
              }
            : { skills: [listedSkill('shared-ok')] },
        close: () => {}
      }
    })
    const srv = (name: string) => ({ ...HTTP, name })

    const bg1 = listings.list(srv('bg1'), { priority: 'background' })
    const bg2 = listings.list(srv('bg2'), { priority: 'background' })
    const abortA = new AbortController()
    const abortB = new AbortController()
    const sharedA = listings.list(srv('shared'), { priority: 'background', signal: abortA.signal })
    const sharedB = listings.list(srv('shared'), { priority: 'background', signal: abortB.signal })
    const abortC1 = new AbortController()
    const abortC2 = new AbortController()
    const bothAbort1 = listings.list(srv('both-abort'), {
      priority: 'background',
      signal: abortC1.signal
    })
    const bothAbort2 = listings.list(srv('both-abort'), {
      priority: 'background',
      signal: abortC2.signal
    })

    expect(started).toEqual(['bg1', 'bg2'])
    abortA.abort()
    expect(await sharedA).toEqual({ status: 'none' })
    abortC1.abort()
    abortC2.abort()
    expect(await bothAbort1).toEqual({ status: 'none' })
    expect(await bothAbort2).toEqual({ status: 'none' })

    gates.get('bg1')!()
    gates.get('bg2')!()
    await Promise.all([bg1, bg2])
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(started).toContain('shared')
    expect(started).not.toContain('both-abort')
    gates.get('shared')!()
    expect(await sharedB).toMatchObject({ status: 'listed' })
  })

  it('does not let a background failure poison live lookups and keeps live slots unblocked by slow background probes', async () => {
    let calls = 0
    const listings = new McpSkillsListings(async () => {
      calls += 1
      if (calls === 1) {
        throw new Error('temporary network outage')
      }
      return {
        request: async (method) =>
          method === 'server/discover'
            ? {
                supportedVersions: ['2026-07-28'],
                capabilities: {
                  resources: {},
                  extensions: { 'io.modelcontextprotocol/skills': {} }
                }
              }
            : { skills: [listedSkill('recovered')] },
        close: () => {}
      }
    })
    expect(await listings.list(HTTP, { priority: 'background' })).toEqual({ status: 'none' })
    expect(await listings.list(HTTP, { priority: 'background' })).toEqual({ status: 'none' })
    expect(calls).toBe(1)
    expect(await listings.list(HTTP, { priority: 'live' })).toMatchObject({ status: 'listed' })
    expect(calls).toBe(2)

    const started: string[] = []
    const gates = new Map<string, () => void>()
    const isolated = new McpSkillsListings(async (server) => {
      started.push(server.name)
      await new Promise<void>((resolve) => {
        gates.set(server.name, resolve)
      })
      return {
        request: async () => ({
          supportedVersions: ['2026-07-28'],
          capabilities: { resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } }
        }),
        close: () => {}
      }
    })
    const srv = (name: string) => ({ ...HTTP, name })
    const slowBg1 = isolated.list(srv('slow-bg1'), { priority: 'background' })
    const slowBg2 = isolated.list(srv('slow-bg2'), { priority: 'background' })
    const lives = [1, 2, 3, 4].map((n) => isolated.list(srv(`live-${n}`), { priority: 'live' }))
    expect(started).toEqual(['slow-bg1', 'slow-bg2', 'live-1', 'live-2', 'live-3', 'live-4'])
    for (const resolve of gates.values()) {
      resolve()
    }
    await Promise.all([slowBg1, slowBg2, ...lives])
  })
})
