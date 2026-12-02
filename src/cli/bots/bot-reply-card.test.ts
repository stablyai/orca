import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { readStdinMock } = vi.hoisted(() => ({ readStdinMock: vi.fn() }))
vi.mock('../arguments/flag-or-stdin-payload', () => ({
  readStdin: readStdinMock
}))

import { readReplyCard } from './bot-reply-card'
import { BOT_REPLY_HANDLERS } from './bot-reply'
import type { HandlerContext } from '../dispatch/dispatch'
import { reportCliError } from '../output/cli-error'
import { RuntimeClientError } from '../runtime/connection/types'

function fakeClient(call: ReturnType<typeof vi.fn>): HandlerContext['client'] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bot reply tests only invoke client.call.
  return { call } as unknown as HandlerContext['client']
}

const flags = (entries: Record<string, string | boolean>) =>
  new Map<string, string | boolean>(Object.entries(entries))

const VALID_CARD = {
  title: 'Deploy #42',
  subtitle: 'Production',
  blocks: [
    { type: 'text', text: 'All checks passed.' },
    { type: 'links', links: [{ label: 'Build', url: 'https://example.com/builds/42' }] }
  ]
}

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-card-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  readStdinMock.mockReset()
  vi.restoreAllMocks()
  delete process.env.ORCA_AGENT_SESSION_ID
  delete process.env.ORCA_PANE_KEY
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('orca bot reply --card-file', () => {
  it('returns undefined when --card-file is absent', async () => {
    expect(await readReplyCard(flags({ text: 'hello' }), process.cwd())).toBeUndefined()
  })

  it('reads and validates a card from a file and from stdin (-)', async () => {
    const dir = await makeTempDir()
    const filePath = join(dir, 'card.json')
    await writeFile(filePath, JSON.stringify(VALID_CARD), 'utf8')

    const fromFile = await readReplyCard(flags({ 'card-file': 'card.json' }), dir)
    expect(fromFile).toEqual(VALID_CARD)

    readStdinMock.mockResolvedValue(JSON.stringify(VALID_CARD))
    const fromStdin = await readReplyCard(flags({ 'card-file': '-' }), dir)
    expect(readStdinMock).toHaveBeenCalledWith('card')
    expect(fromStdin).toEqual(VALID_CARD)
  })

  it('refuses flag combinations before reading any file', async () => {
    const combinations: Record<string, string | boolean>[] = [
      { 'card-file': 'missing.json', text: 'hi' },
      { 'card-file': 'missing.json', 'text-file': 'msg.txt' },
      { 'card-file': 'missing.json', file: 'a.png' },
      { 'card-file': 'missing.json', choice: 'Yes' },
      { 'card-file': 'missing.json', note: 'a.ts:1:x' }
    ]
    for (const combined of combinations) {
      await expect(readReplyCard(flags(combined), process.cwd())).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'Send the card in a reply of its own; put any words in its text blocks.'
      })
    }

    await expect(
      readReplyCard(flags({ 'card-file': 'missing.json', react: 'thumbsup' }), process.cwd())
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Send the card in a reply of its own; use --react separately.'
    })

    const callMock = vi.fn()
    await expect(
      BOT_REPLY_HANDLERS['bot reply']!({
        flags: flags({ 'leave-thread': true, 'card-file': 'missing.json' }),
        client: fakeClient(callMock),
        json: false,
        cwd: process.cwd()
      })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Use --leave-thread on its own: post anything else in its own reply first.'
    })
    expect(callMock).not.toHaveBeenCalled()
  })

  it('reports invalid JSON with line and column position as invalid_card', async () => {
    readStdinMock.mockResolvedValue('{\n  "title": "Broken",\n  "blocks": [\n}')
    let caught: unknown
    try {
      await readReplyCard(flags({ 'card-file': '-' }), process.cwd())
    } catch (error) {
      caught = error
    }
    if (!(caught instanceof RuntimeClientError)) {
      throw new Error(`expected RuntimeClientError, got ${String(caught)}`)
    }
    expect(caught.code).toBe('invalid_card')
    expect(caught.message).toMatch(/The card wasn't posted/)
    expect(caught.message).toMatch(/1\. card: invalid JSON at line 4, column 1/)
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    reportCliError(caught, true)
    const jsonErr = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(jsonErr.ok).toBe(false)
    expect(jsonErr.error.code).toBe('invalid_card')
    expect(jsonErr.error.data).toMatchObject({
      issues: [expect.stringMatching(/line 4, column 1/)]
    })
  })

  it('formats numbered validation issues and exposes them in JSON error data', async () => {
    readStdinMock.mockResolvedValue(
      JSON.stringify({
        title: 'Bad',
        blocks: [
          { type: 'image', url: 'http://example.com/a.png', alt: 'Chart' },
          { type: 'button', label: 'Click' }
        ]
      })
    )
    let caught: unknown
    try {
      await readReplyCard(flags({ 'card-file': '-' }), process.cwd())
    } catch (error) {
      caught = error
    }
    if (!(caught instanceof RuntimeClientError)) {
      throw new Error(`expected RuntimeClientError, got ${String(caught)}`)
    }
    expect(caught.code).toBe('invalid_card')
    expect(caught.message).toContain('1. blocks[0].url: must start with https://')
    expect(caught.message).toContain("2. blocks[1].type: 'button' isn't a card block; use links")
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    reportCliError(caught, true)
    const jsonErr = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(jsonErr.error.data).toEqual({
      issues: [
        'blocks[0].url: must start with https://',
        "blocks[1].type: 'button' isn't a card block; use links"
      ]
    })
  })

  it('posts a validated card via connector.act and prints human and JSON shapes', async () => {
    process.env.ORCA_AGENT_SESSION_ID = 'session-card-1'
    readStdinMock.mockResolvedValue(JSON.stringify(VALID_CARD))

    const calls: { method: string; params: unknown }[] = []
    const client = fakeClient(
      vi.fn(async (method: string, params: unknown) => {
        calls.push({ method, params })
        return {
          id: 'req-1',
          ok: true as const,
          result: {
            ok: true,
            result: {
              place: '#deploys',
              url: 'https://slack.example.com/archives/C1/p123'
            }
          }
        }
      })
    )

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const handler = BOT_REPLY_HANDLERS['bot reply']!

    await handler({
      flags: flags({ 'card-file': '-' }),
      client,
      json: false,
      cwd: process.cwd()
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]!.method).toBe('connector.act')
    expect(calls[0]!.params).toMatchObject({
      sessionId: 'session-card-1',
      verb: 'reply',
      args: { card: VALID_CARD, postId: expect.any(String) }
    })
    expect(logSpy).toHaveBeenLastCalledWith(
      'Posted the card to #deploys.\nhttps://slack.example.com/archives/C1/p123'
    )

    readStdinMock.mockResolvedValue(JSON.stringify(VALID_CARD))
    await handler({
      flags: flags({ 'card-file': '-' }),
      client,
      json: true,
      cwd: process.cwd()
    })

    const printed = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(printed).toMatchObject({
      ok: true,
      result: {
        card: {
          status: 'posted',
          place: '#deploys',
          url: 'https://slack.example.com/archives/C1/p123'
        }
      }
    })
  })
})
