import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as callerEnv from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { SlackCard } from '../../shared/connector-slack-card'
import { readBoundedStdin } from '../slack/slack-card-file'
import { readReplyCard } from './bot-reply-card'
import { BOT_REPLY_HANDLERS } from './bot-reply'
import type { HandlerContext } from '../dispatch/dispatch'
import { reportCliError } from '../output/cli-error'
import { RuntimeClientError } from '../runtime/connection/types'

function fakeClient(call: ReturnType<typeof vi.fn>): HandlerContext['client'] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bot reply tests only invoke client.call.
  return { call } as unknown as HandlerContext['client']
}

function fakeStdin(content: string): NodeJS.ReadableStream & { isTTY?: boolean } {
  return Readable.from([Buffer.from(content, 'utf8')])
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
  vi.restoreAllMocks()
  delete process.env.ORCA_AGENT_SESSION_ID
  delete process.env.ORCA_PANE_KEY
  delete process.env.ORCA_CLI_CWD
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

    const fromStdin = await readReplyCard(
      flags({ 'card-file': '-' }),
      dir,
      fakeStdin(JSON.stringify(VALID_CARD))
    )
    expect(fromStdin).toEqual(VALID_CARD)
  })

  it('reads a card file saved with a UTF-8 BOM', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'card.json'), `\uFEFF${JSON.stringify(VALID_CARD)}`, 'utf8')
    expect(await readReplyCard(flags({ 'card-file': 'card.json' }), dir)).toEqual(VALID_CARD)
  })

  it('reads a UTF-16LE card file and stdin, as Windows PowerShell 5.1 writes them', async () => {
    const dir = await makeTempDir()
    const utf16 = Buffer.from(`\uFEFF${JSON.stringify(VALID_CARD)}`, 'utf16le')
    await writeFile(join(dir, 'card.json'), utf16)
    expect(await readReplyCard(flags({ 'card-file': 'card.json' }), dir)).toEqual(VALID_CARD)
    expect(await readReplyCard(flags({ 'card-file': '-' }), dir, Readable.from([utf16]))).toEqual(
      VALID_CARD
    )
  })

  it('aborts oversized stdin streams without buffering past MAX_CARD_FILE_BYTES and refuses forwarded file reads', async () => {
    let chunksPulled = 0
    const oversized = new Readable({
      read() {
        chunksPulled++
        this.push(Buffer.alloc(64 * 1024, 0x20))
      }
    })
    await expect(readBoundedStdin(oversized)).rejects.toMatchObject({
      code: 'invalid_card'
    })
    expect(chunksPulled).toBeLessThanOrEqual(6)

    process.env.ORCA_CLI_CWD = '/remote/repo'
    await expect(
      readReplyCard(flags({ 'card-file': 'card.json' }), process.cwd())
    ).rejects.toMatchObject({
      code: 'invalid_environment'
    })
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
    let caught: unknown
    try {
      await readReplyCard(
        flags({ 'card-file': '-' }),
        process.cwd(),
        fakeStdin('{\n  "title": "Broken",\n  "blocks": [\n}')
      )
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
    let caught: unknown
    try {
      await readReplyCard(
        flags({ 'card-file': '-' }),
        process.cwd(),
        fakeStdin(
          JSON.stringify({
            title: 'Bad',
            blocks: [
              { type: 'image', url: 'http://example.com/a.png', alt: 'Chart' },
              { type: 'button', label: 'Click' }
            ]
          })
        )
      )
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
    const dir = await makeTempDir()
    await writeFile(join(dir, 'card.json'), JSON.stringify(VALID_CARD), 'utf8')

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
      flags: flags({ 'card-file': 'card.json' }),
      client,
      json: false,
      cwd: dir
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

    await handler({
      flags: flags({ 'card-file': 'card.json' }),
      client,
      json: true,
      cwd: dir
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

  it('keeps overlapping drafts in the right threads when the bot home is shared', async () => {
    const cwd = await makeTempDir()
    const session = new AsyncLocalStorage<string>()
    vi.spyOn(callerEnv, 'readInjectedAgentSessionId').mockImplementation(() => session.getStore())
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const firstCard = { title: 'API rollout', blocks: [{ type: 'text', text: 'Version 2.8.0' }] }
    const secondCard = {
      title: 'Worker rollout',
      blocks: [{ type: 'text', text: 'Version 3.1.2' }]
    }
    const reply = BOT_REPLY_HANDLERS['bot reply']!

    async function postDrafts(firstPath: string, secondPath: string) {
      const delivered = new Map<string, SlackCard>()
      const client = fakeClient(
        vi.fn(async (_method: string, params: { sessionId: string; args: { card: SlackCard } }) => {
          delivered.set(params.sessionId, params.args.card)
          return { ok: true, result: { ok: true, result: { place: '#deploys' } } }
        })
      )
      // Both drafts finish before either reply reads its path.
      await writeFile(join(cwd, firstPath), JSON.stringify(firstCard))
      await writeFile(join(cwd, secondPath), JSON.stringify(secondCard))
      const post = (thread: string, path: string) =>
        session.run(thread, () =>
          reply({ flags: flags({ 'card-file': path }), client, json: false, cwd })
        )
      await Promise.all([post('thread-a', firstPath), post('thread-b', secondPath)])
      return delivered
    }

    expect(await postDrafts('card.json', 'card.json')).toEqual(
      new Map([
        ['thread-a', secondCard],
        ['thread-b', secondCard]
      ])
    )
    expect(
      await postDrafts(`slack-card-${randomUUID()}.json`, `slack-card-${randomUUID()}.json`)
    ).toEqual(
      new Map([
        ['thread-a', firstCard],
        ['thread-b', secondCard]
      ])
    )
  })
})

it('rejects --file-stdin combined with --card-file', async () => {
  delete process.env.ORCA_AGENT_SESSION_ID
  const callMock = vi.fn()
  await expect(
    BOT_REPLY_HANDLERS['bot reply']!({
      flags: flags({ 'file-stdin': '', 'card-file': 'missing.json' }),
      client: fakeClient(callMock),
      json: false,
      cwd: process.cwd()
    })
  ).rejects.toMatchObject({
    code: 'invalid_argument',
    message: 'Send --file-stdin on its own.'
  })
  expect(callMock).not.toHaveBeenCalled()
})
