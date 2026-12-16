import { afterEach, describe, expect, it } from 'vitest'
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import type { AgentReadEntry } from '#shared/agent-conversations/agent-conversation-contracts'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { readTerminalAgentPage, type TerminalAgentReadPage } from './terminal-agent-read-page'

const OWNER = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function transcriptFile(lines: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-read-page-'))
  dirs.push(dir)
  const path = join(dir, 'transcript.jsonl')
  writeFileSync(path, lines.map((line) => `${line}\n`).join(''))
  return path
}

/** A Codex transcript as Codex leaves it after weeks idle. */
function compressedTranscriptFile(lines: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-read-page-'))
  dirs.push(dir)
  const path = join(dir, 'rollout.jsonl.zst')
  writeFileSync(path, zstdCompressSync(Buffer.from(lines.map((line) => `${line}\n`).join(''))))
  return path
}

/** Whole seconds, so restoring this mtime restores it to the nanosecond. */
const ARCHIVED_AT = 1_700_000_000

const codexMessage = (text: string) =>
  JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: text } })

/** A command as current Codex saves it: a script's call, the command's own record, its output. */
const codexScript = (id: string) => {
  const output = `${id} passed`
  return [
    {
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        call_id: id,
        name: 'exec',
        input: 'text(await tools.exec_command({cmd:"pnpm test"}))'
      }
    },
    {
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: {
          id: `exec-${id}`,
          type: 'CommandExecution',
          command: ['/bin/zsh', '-lc', 'pnpm test'],
          status: 'completed',
          aggregated_output: output,
          exit_code: 0
        }
      }
    },
    {
      type: 'response_item',
      payload: {
        type: 'custom_tool_call_output',
        call_id: id,
        output: `Script completed\nWall time 0.1 seconds\nOutput:\n{"chunk_id":"9f9623","wall_time_seconds":0.1,"exit_code":0,"output":${JSON.stringify(output)}}`
      }
    }
  ].map((record) => JSON.stringify(record))
}

const message = (id: string, role: 'user' | 'assistant' = 'assistant') =>
  JSON.stringify({ type: role, uuid: id, message: { role, content: [{ type: 'text', text: id }] } })

/** Six blocks of text that JSON escapes to six bytes a character, so a page of them outgrows
 *  the response bound and its oldest messages are dropped. */
const heavyMessage = (id: string) =>
  JSON.stringify({
    type: 'assistant',
    uuid: id,
    message: {
      role: 'assistant',
      content: Array.from({ length: 6 }, () => ({
        type: 'text',
        text: `${id} ${'\u0007'.repeat(2_000)}`
      }))
    }
  })

/** One Muse transcript record that holds several messages. */
const museFrame = (...texts: string[]) =>
  JSON.stringify({
    retained_frame: 'x',
    children: texts.map((text) => ({
      record_json: JSON.stringify({
        id: text.split(' ')[0],
        payload_type: 'runtime.session',
        payload: { kind: 'run', event: { kind: 'assistant_message_committed', text } }
      })
    }))
  })

const metadata = (id: string) => JSON.stringify({ type: 'summary', summary: id, leafUuid: id })

function readPage(
  path: string,
  limit: number,
  cursor?: string,
  orcaSessionId = OWNER,
  agent: AgentType = 'claude'
): Promise<TerminalAgentReadPage> {
  return readTerminalAgentPage({
    orcaSessionId,
    agent,
    sessionId: 'provider-session',
    transcriptPath: path,
    limit,
    ...(cursor !== undefined ? { cursor } : {})
  })
}

/** Every page from the newest to the one with no cursor; `between` runs after each page. */
async function readEveryPage(
  path: string,
  limit: number,
  { between, agent }: { between?: () => void; agent?: AgentType } = {}
): Promise<TerminalAgentReadPage[]> {
  const pages: TerminalAgentReadPage[] = []
  let cursor: string | undefined
  while (pages.length < 200) {
    const page = await readPage(path, limit, cursor, OWNER, agent)
    pages.push(page)
    if (page.nextCursor === null) {
      return pages
    }
    cursor = page.nextCursor
    between?.()
  }
  throw new Error('paging did not end')
}

const MIB = 1024 * 1024
/** Non-message records filling `bytes`, longer than one scan window when over 8 MiB. */
const metadataStretch = (bytes: number) =>
  Array.from({ length: Math.ceil(bytes / 1_024) }, (_, index) =>
    JSON.stringify({ type: 'summary', summary: 'x'.repeat(1_000), leafUuid: `s${index}` })
  )

/** Over 2 MiB, where a read without a scan window skips a record. */
const OVERSIZED_PAD = 'A'.repeat(2.5 * MIB)
/** About 12,000 characters, so a record's closing markup sits far into its string. */
const longText = (id: string) =>
  [id, ...Array.from({ length: 400 }, (_, index) => `line ${index} of a long text`)].join('\n')
const toolEntry = (name: string): AgentReadEntry => ({
  kind: 'message',
  role: 'assistant',
  text: '',
  tools: [{ name }]
})

/** Per agent with a transcript decoder: records that hold `pad` where no entry shows it, and
 *  what they read as. Some are classified by markup in a long text. Each starts with a tool call
 *  whose input holds `pad`, so the oldest page holds it. */
const OVERSIZED_RECORD_CASES: {
  agent: AgentType
  records: ((pad: string) => unknown)[]
  read: { entries: AgentReadEntry[]; state?: string }
}[] = [
  {
    agent: 'claude',
    records: [
      (pad) => ({
        type: 'assistant',
        uuid: 'call',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: '/a', content: pad } }
          ]
        }
      }),
      (pad) => ({
        type: 'user',
        uuid: 'result',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: pad }]
        }
      }),
      // A `/recap` reply is told from other system rows by its closing stdout tag.
      (pad) => ({
        type: 'system',
        subtype: 'local_command',
        uuid: 'recap',
        commandRun: { command: 'recap' },
        content: `<local-command-stdout>${longText('recap')}</local-command-stdout>`,
        padding: pad
      }),
      (pad) => ({ type: 'api-request-blob', uuid: 'blob', body: pad }),
      (pad) => ({
        type: 'user',
        uuid: 'pictures',
        message: {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pad } },
            { type: 'text', text: longText('pictures') }
          ]
        }
      })
    ],
    read: {
      entries: [
        toolEntry('Write'),
        { kind: 'message', role: 'system', text: longText('recap') },
        { kind: 'message', role: 'user', text: longText('pictures') }
      ],
      // The newest record is the prompt, so its unfinished turn reads as working.
      state: 'working'
    }
  },
  {
    agent: 'codex',
    records: [
      (pad) => ({
        type: 'response_item',
        payload: {
          type: 'custom_tool_call',
          name: 'apply_patch',
          call_id: 'c1',
          input: `*** Begin Patch\n${pad}`
        }
      }),
      (pad) => ({
        type: 'response_item',
        payload: { type: 'custom_tool_call_output', call_id: 'c1', output: pad }
      }),
      // A skill expansion is a user row, told from a prompt by its opening tag.
      (pad) => ({
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: `<skill>\n${longText('skill')}\n</skill>` }],
        padding: pad
      }),
      (pad) => ({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            type: 'AgentMessage',
            id: 'reply',
            content: [{ type: 'Text', text: longText('reply') }]
          }
        },
        padding: pad
      }),
      (pad) => ({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            type: 'UserMessage',
            id: 'prompt',
            content: [
              { type: 'image', image_url: `data:image/png;base64,${pad}` },
              { type: 'text', text: 'codex prompt' }
            ]
          }
        }
      })
    ],
    read: {
      entries: [
        toolEntry('apply_patch'),
        { kind: 'message', role: 'assistant', text: longText('reply') },
        { kind: 'message', role: 'user', text: 'codex prompt' }
      ]
    }
  },
  {
    agent: 'grok',
    records: [
      (pad) => ({
        type: 'tool_call',
        id: 'call',
        name: 'write_file',
        arguments: { path: '/a', content: pad }
      }),
      (pad) => ({ type: 'tool_result', id: 'result', content: pad }),
      (pad) => ({ type: 'assistant', id: 'reply', content: longText('reply'), padding: pad }),
      // Grok's bootstrap context is a user row, told from a prompt by its closing tags.
      (pad) => ({
        type: 'user',
        id: 'bootstrap',
        content: `<user_info>os: linux</user_info>\n<rules>\n${longText('rules')}\n</rules>`,
        padding: pad
      }),
      (pad) => ({
        type: 'user',
        id: 'prompt',
        content: '<user_query>grok prompt</user_query>',
        padding: pad
      })
    ],
    read: {
      entries: [
        toolEntry('write_file'),
        { kind: 'message', role: 'assistant', text: longText('reply') },
        { kind: 'message', role: 'user', text: 'grok prompt' }
      ]
    }
  },
  {
    agent: 'omp',
    records: [
      (pad) => ({
        type: 'message',
        id: 'call',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', name: 'write', arguments: { path: '/a', content: pad } }]
        }
      }),
      (pad) => ({ type: 'message', id: 'result', message: { role: 'toolResult', content: pad } }),
      (pad) => ({
        type: 'message',
        id: 'reply',
        message: { role: 'assistant', content: [{ type: 'text', text: longText('reply') }] },
        padding: pad
      }),
      (pad) => ({
        type: 'message',
        id: 'prompt',
        message: {
          role: 'user',
          content: [
            { type: 'image', data: pad, mimeType: 'image/png' },
            { type: 'text', text: 'omp prompt' }
          ]
        }
      })
    ],
    read: {
      entries: [
        toolEntry('write'),
        { kind: 'message', role: 'assistant', text: longText('reply') },
        { kind: 'message', role: 'user', text: 'omp prompt' }
      ]
    }
  }
]

const skipped = (size: string): AgentReadEntry => ({
  kind: 'message',
  role: 'system',
  text: `(a transcript record too large to read was skipped: ${size})`,
  unreadable: true
})

const idOf = (entry: AgentReadEntry) => (entry.kind === 'message' ? entry.text.split(' ')[0] : '')
const assembled = (pages: readonly TerminalAgentReadPage[]) =>
  pages.toReversed().flatMap((page) => page.entries.map(idOf))

describe('readTerminalAgentPage', () => {
  it('pages back to the start with every message once, in order, while the agent appends', async () => {
    const lines: string[] = []
    const ids: string[] = []
    for (let index = 0; index < 23; index++) {
      if (index % 4 === 0) {
        lines.push(metadata(`meta${index}`))
      }
      ids.push(`e${index}`)
      lines.push(message(`e${index}`, index % 2 === 0 ? 'user' : 'assistant'))
    }
    const path = transcriptFile(lines)
    let appended = 0
    const pages = await readEveryPage(path, 3, {
      between: () => {
        appendFileSync(path, `${message(`new${appended++}`)}\n`)
      }
    })

    expect(assembled(pages)).toEqual(ids)
    expect(pages.map((page) => page.entries.length)).toEqual([3, 3, 3, 3, 3, 3, 3, 2])
    const fresh = await readPage(path, 3)
    expect(fresh.entries.map(idOf)).toEqual(['new4', 'new5', 'new6'])
  })

  it('keeps messages the response bound drops for the next page, each whole', async () => {
    const ids = Array.from({ length: 45 }, (_, index) => `h${index}`)
    const path = transcriptFile(ids.map(heavyMessage))
    const pages = await readEveryPage(path, 20)

    expect(assembled(pages)).toEqual(ids)
    // The bound, not the limit of 20, ends each page before the last.
    expect(pages.slice(0, -1).every((page) => page.entries.length < 20)).toBe(true)
    expect(pages.toReversed().flatMap((page) => page.entries)).toEqual(
      ids.map((id) => ({
        kind: 'message',
        role: 'assistant',
        text: Array.from({ length: 6 }, () => `${id} ${'\u0007'.repeat(2_000)}`).join('\n')
      }))
    )
  })

  it('ends with no cursor where the first message follows leading metadata', async () => {
    const path = transcriptFile([
      metadata('a'),
      metadata('b'),
      metadata('c'),
      ...['e0', 'e1', 'e2', 'e3', 'e4'].map((id) => message(id))
    ])
    const pages = await readEveryPage(path, 2)

    expect(pages.map((page) => page.entries.map(idOf))).toEqual([
      ['e3', 'e4'],
      ['e1', 'e2'],
      ['e0']
    ])
  })

  it.each([
    [
      'replaced',
      (path: string) => {
        writeFileSync(`${path}.copy`, readFileSync(path))
        renameSync(`${path}.copy`, path)
      }
    ],
    ['shortened below the cursor', (path: string) => truncateSync(path, 40)],
    ['shortened above the cursor', (path: string) => truncateSync(path, statSync(path).size - 10)],
    [
      'rewritten in place to the same size',
      (path: string) => {
        writeFileSync(path, readFileSync(path, 'utf8').replace('"e1"', '"x1"'))
        utimesSync(path, 0, 2_000_000_000)
      }
    ]
  ])('refuses a cursor as stale once the file is %s', async (_change, change) => {
    const path = transcriptFile(Array.from({ length: 10 }, (_, index) => message(`e${index}`)))
    const cursor = (await readPage(path, 3)).nextCursor!
    change(path)

    await expect(readPage(path, 3, cursor)).rejects.toMatchObject({ code: 'agent_cursor_stale' })
  })

  it('refuses a cursor that was never valid for this agent', async () => {
    const path = transcriptFile(Array.from({ length: 10 }, (_, index) => message(`e${index}`)))
    const foreign = (await readPage(path, 3, undefined, 'another-agent')).nextCursor!
    const own = (await readPage(path, 3)).nextCursor!
    const payload = JSON.parse(Buffer.from(own.slice('oar1_'.length), 'base64url').toString())
    const tampered = (changes: Record<string, number>) =>
      `oar1_${Buffer.from(JSON.stringify({ ...payload, ...changes })).toString('base64url')}`

    for (const cursor of [
      foreign,
      'oar1_not-json',
      'owr1_e30',
      tampered({ v: 2 }),
      `${own}${'A'.repeat(4_096)}`,
      // A record end belongs to an inside-record cursor, after its offset and inside the file.
      tampered({ e: payload.p + 1 }),
      tampered({ r: 1, e: payload.p }),
      tampered({ r: 1, e: payload.s })
    ]) {
      await expect(readPage(path, 3, cursor)).rejects.toMatchObject({
        code: 'agent_cursor_invalid'
      })
    }
    expect((await readPage(path, 3, own)).entries.map(idOf)).toEqual(['e4', 'e5', 'e6'])
  })

  it('pages across non-message stretches longer than the scan window', async () => {
    const path = transcriptFile([
      message('e0'),
      message('e1'),
      ...metadataStretch(9 * MIB),
      message('e2'),
      message('e3'),
      ...metadataStretch(9 * MIB)
    ])
    const pages = await readEveryPage(path, 5)

    expect(pages.map((page) => page.entries.map(idOf))).toEqual([
      [],
      ['e2', 'e3'],
      [],
      ['e0', 'e1']
    ])
  })

  it('shows a record longer than the scan window once, with its size', async () => {
    const path = transcriptFile(['e0', 'e1', 'e2'].map((id) => message(id)))
    appendFileSync(path, `{"type":"assistant","text":"${'x'.repeat(20 * MIB)}"}\n`)
    const pages = await readEveryPage(path, 5)

    // The record's start is in the third window, so its entry shows there.
    expect(pages.map((page) => page.entries.map(idOf))).toEqual([[], [], ['e0', 'e1', 'e2', '(a']])
    expect(pages[2]).toMatchObject({ limited: true, nextCursor: null })
    expect(pages[2]!.entries.at(-1)).toEqual(skipped('20.0 MB'))
  })

  it('passes over an unfinished record longer than the scan window without an entry', async () => {
    const path = transcriptFile(['e0', 'e1', 'e2'].map((id) => message(id)))
    appendFileSync(path, `{"type":"assistant","text":"${'x'.repeat(20 * MIB)}"}`)
    const pages = await readEveryPage(path, 5)

    expect(pages.map((page) => page.entries.map(idOf))).toEqual([[], [], ['e0', 'e1', 'e2']])
  })

  it('moves each cursor strictly back across a record exactly one window long', async () => {
    const head = '{"type":"assistant","text":"'
    const windowRecord = `${head}${'x'.repeat(8 * MIB - head.length - 3)}"}`
    const path = transcriptFile([message('e0'), message('e1'), windowRecord])
    const pages = await readEveryPage(path, 1)
    const offsets = pages
      .flatMap((page) => (page.nextCursor ? [page.nextCursor] : []))
      .map((cursor) => JSON.parse(Buffer.from(cursor.slice(5), 'base64url').toString()).p)

    expect(pages.map((page) => page.entries.map(idOf))).toEqual([[], ['(a'], ['e1'], ['e0']])
    expect(offsets).toEqual(offsets.toSorted((a, b) => b - a))
    expect(new Set(offsets).size).toBe(offsets.length)
  })

  it.each(OVERSIZED_RECORD_CASES)(
    'reads an oversized $agent record as it would at normal size',
    async ({ agent, records, read }) => {
      for (const [size, pad] of [
        ['normal size', 'A'],
        ['over 2 MiB', OVERSIZED_PAD]
      ]) {
        const path = transcriptFile(records.map((record) => JSON.stringify(record(pad))))
        const pages = await readEveryPage(path, 2, { agent })

        expect(
          { entries: pages.toReversed().flatMap((page) => page.entries), state: pages[0]!.state },
          size
        ).toEqual(read)
        // No entry is shortened, so only an older page limits a page.
        expect(
          pages.map((page) => page.limited),
          size
        ).toEqual(pages.map((page) => page.nextCursor !== null))
      }
    }
  )

  it('cuts a message larger than a page to fit, measuring only what its entry shows', async () => {
    const big = `big ${'x'.repeat(MIB)}`
    // A tool result's edit patch larger than a page, which no entry shows.
    const hunk = {
      oldStart: 1,
      oldLines: 0,
      newStart: 1,
      newLines: 400,
      lines: Array.from({ length: 400 }, () => `+${'x'.repeat(40)}`)
    }
    const path = transcriptFile([
      message('e0'),
      JSON.stringify({
        type: 'assistant',
        uuid: 'big',
        message: { role: 'assistant', content: [{ type: 'text', text: big }] }
      }),
      JSON.stringify({
        type: 'user',
        uuid: 'edited',
        toolUseResult: { filePath: '/a', structuredPatch: Array.from({ length: 40 }, () => hunk) },
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'ok' },
            { type: 'text', text: 'edited, please review' }
          ]
        }
      }),
      message('e1')
    ])
    const pages = await readEveryPage(path, 2)
    const entries = pages.toReversed().flatMap((page) => page.entries)

    expect(entries.map(idOf)).toEqual(['e0', 'big', 'edited,', 'e1'])
    expect(entries[2]).toEqual({ kind: 'message', role: 'user', text: 'edited, please review' })
    const cut = entries[1]!
    expect(cut.shortened).toBe(true)
    const text = cut.kind === 'message' ? cut.text : ''
    expect(big.startsWith(text.slice(0, text.indexOf('\n')))).toBe(true)
    expect(text.length).toBeGreaterThan(256 * 1_024)
    // The response bound holds a page's entries; the cursor and other fields come on top.
    expect(
      pages.every((page) => Buffer.byteLength(JSON.stringify(page.entries)) <= 512 * 1_024)
    ).toBe(true)
  })

  it("keeps one record's messages on one page, cut together when they outgrow it", async () => {
    const large = 'x'.repeat(300 * 1_024)
    const path = transcriptFile([
      museFrame('m0'),
      museFrame('a0 short', `a1 ${large}`, `a2 ${large}`),
      museFrame('b0 short', `b1 ${large}`)
    ])
    const pages = await readEveryPage(path, 10, { agent: 'muse' })

    expect(pages.map((page) => page.entries.map(idOf))).toEqual([
      ['b0', 'b1'],
      ['a0', 'a1', 'a2'],
      ['m0']
    ])
    expect(pages[1]!.entries.map((entry) => entry.shortened ?? false)).toEqual([false, true, true])
    expect(Buffer.byteLength(JSON.stringify(pages[1]!.entries))).toBeLessThanOrEqual(512 * 1_024)
  })

  it('pages a compressed transcript back to the start with every message once, in order', async () => {
    const ids = Array.from({ length: 45 }, (_, index) => `z${index}`)
    // Every other message fills a seventh of the response bound, so the bound ends each page.
    const path = compressedTranscriptFile(
      ids.flatMap((id, index) => [
        JSON.stringify({ type: 'turn_context', payload: { cwd: '/w' } }),
        codexMessage(index % 2 === 0 ? `${id} ${'\u0007'.repeat(12_000)}` : id)
      ])
    )
    // Smaller than one large record, so cursors name offsets past the archive's own size.
    expect(statSync(path).size).toBeLessThan(72_000)
    const pages = await readEveryPage(path, 20, { agent: 'codex' })

    expect(assembled(pages)).toEqual(ids)
    expect(pages.length).toBeGreaterThan(2)
    expect(pages.slice(0, -1).every((page) => page.entries.length < 20)).toBe(true)
  })

  it.each([
    [
      'rewritten in place to the same length, its mtime restored',
      (path: string) => {
        const issued = statSync(path, { bigint: true }).ctimeNs
        // A coarse file clock (Linux before 6.13) can give the rewrite the ctime the cursor saw.
        do {
          writeFileSync(path, readFileSync(path))
          utimesSync(path, ARCHIVED_AT, ARCHIVED_AT)
        } while (statSync(path, { bigint: true }).ctimeNs === issued)
      }
    ],
    [
      'superseded by a newer plain transcript beside it',
      (path: string) =>
        writeFileSync(path.slice(0, -'.zst'.length), zstdDecompressSync(readFileSync(path)))
    ]
  ])('refuses a compressed transcript cursor as stale once it is %s', async (_change, change) => {
    const path = compressedTranscriptFile(
      Array.from({ length: 10 }, (_, index) => codexMessage(`z${index}`))
    )
    utimesSync(path, ARCHIVED_AT, ARCHIVED_AT)
    const cursor = (await readPage(path, 3, undefined, OWNER, 'codex')).nextCursor!
    change(path)

    await expect(readPage(path, 3, cursor, OWNER, 'codex')).rejects.toMatchObject({
      code: 'agent_cursor_stale'
    })
  })

  it.each([
    ['plain', transcriptFile],
    ['compressed', compressedTranscriptFile]
  ])('pages a %s Codex transcript past its scripts, each command once', async (_kind, file) => {
    const ids = Array.from({ length: 24 }, (_, index) => `m${index}`)
    const shown = (pages: readonly TerminalAgentReadPage[]) =>
      pages
        .toReversed()
        .flatMap((page) => page.entries)
        .map((entry) =>
          entry.kind === 'message' ? (entry.tools?.[0]?.name ?? idOf(entry)) : entry.kind
        )
    const expected = ids.flatMap((id) => [id, 'shell'])
    // Each page is full of text, so the bound cuts between a message and the script after it.
    const heavy = file(
      ids.flatMap((id) => [codexMessage(`${id} ${'\u0007'.repeat(12_000)}`), ...codexScript(id)])
    )
    const heavyPages = await readEveryPage(heavy, 200, { agent: 'codex' })
    expect(heavyPages.length).toBeGreaterThan(2)
    expect(shown(heavyPages)).toEqual(expected)

    // A reply that fills its page alone leaves the whole script before it to the older page.
    const huge = file(
      ids
        .slice(0, 4)
        .flatMap((id) => [codexMessage(`${id} ${'\u0007'.repeat(100_000)}`), ...codexScript(id)])
    )
    expect(shown(await readEveryPage(huge, 200, { agent: 'codex' }))).toEqual(expected.slice(0, 8))

    // A limit can end a page inside a script, whose call then stays on the older page.
    const light = file(ids.flatMap((id) => [codexMessage(id), ...codexScript(id)]))
    for (const limit of [1, 2, 3, 4, 5, 7]) {
      const pages = await readEveryPage(light, limit, { agent: 'codex' })
      expect(shown(pages).filter((name) => name !== 'exec')).toEqual(expected)
    }
    expect(shown(await readEveryPage(light, 4, { agent: 'codex' }))).toEqual(expected)
  })

  it('shows a message whole past the blocks a worker read keeps', async () => {
    const image = { type: 'image', source: { type: 'url', url: 'https://example.test/a.png' } }
    const path = transcriptFile([
      message('e0'),
      JSON.stringify({
        type: 'user',
        uuid: 'images-then-text',
        message: {
          role: 'user',
          content: [...Array.from({ length: 6 }, () => image), { type: 'text', text: 'the prompt' }]
        }
      }),
      message('e1')
    ])

    expect((await readPage(path, 5)).entries).toEqual([
      { kind: 'message', role: 'assistant', text: 'e0' },
      { kind: 'message', role: 'user', text: 'the prompt' },
      { kind: 'message', role: 'assistant', text: 'e1' }
    ])
  })
})
