import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareJcodeImport } from './journal-jcode-import'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  LEGACY_IMPORT_BLOCK_LIMITS,
  MAX_LEGACY_IMPORT_RETAINED_BYTES
} from './journal-transcript-import-limits'

let dir = ''
const id = 'session_sheep_1795887171124_193de0e33504e169'

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jcode-import-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const writeSnapshot = (body: unknown) => writeFile(join(dir, `${id}.json`), JSON.stringify(body))
const prepare = (filePath: string) =>
  prepareJcodeImport(id, { filePath }, LEGACY_IMPORT_BLOCK_LIMITS, MAX_LEGACY_IMPORT_RETAINED_BYTES)

describe('jcode transcript import', () => {
  it('imports prompts, replies, reasoning and tools while skipping injected context', async () => {
    await writeSnapshot({
      id,
      working_dir: dir,
      messages: [
        {
          id: 'system',
          role: 'user',
          display_role: 'system',
          content: [{ type: 'text', text: '<system-reminder>context</system-reminder>' }]
        },
        {
          id: 'prompt',
          role: 'user',
          content: [{ type: 'text', text: 'Reply with exactly OK' }],
          timestamp: '2026-11-28T17:32:54Z'
        },
        {
          id: 'answer',
          role: 'assistant',
          content: [
            { type: 'text', text: 'OK' },
            { type: 'reasoning', text: 'It is a simple prompt.' },
            { type: 'tool_use', id: 'call-1', name: 'read', input: { path: 'a.txt' } }
          ],
          timestamp: '2026-11-28T17:32:56Z'
        },
        {
          id: 'result',
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'contents' }],
          timestamp: '2026-11-28T17:32:57Z'
        }
      ]
    })

    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported.ok).toBe(true)
    if (!imported.ok) {
      return
    }
    expect(imported.items.map((item) => item.identity)).toEqual([
      { provider: 'legacy', agent: 'jcode', sessionId: id, recordId: 'prompt:0' },
      { provider: 'legacy', agent: 'jcode', sessionId: id, recordId: 'answer:0' },
      { provider: 'legacy', agent: 'jcode', sessionId: id, recordId: 'answer:1' },
      { provider: 'legacy', agent: 'jcode', sessionId: id, recordId: 'answer:2' },
      { provider: 'legacy', agent: 'jcode', sessionId: id, recordId: 'result:0' }
    ])
    expect(imported.items.map((item) => item.body)).toEqual([
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Reply with exactly OK' }] },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'OK' }] },
      {
        kind: 'message',
        role: 'reasoning',
        blocks: [{ type: 'text', text: 'It is a simple prompt.' }]
      },
      {
        kind: 'tool-call',
        name: 'read',
        input: { path: 'a.txt' },
        callId: 'call-1',
        state: 'completed'
      },
      {
        kind: 'message',
        role: 'tool',
        blocks: [{ type: 'tool-result', output: 'contents', callId: 'call-1' }]
      }
    ])
    expect(imported.items[0]?.observedAt).toBe(Date.parse('2026-11-28T17:32:54Z'))
    expect(imported.forkTipItemIds).toEqual([
      agentJournalItemKey({
        provider: 'legacy',
        agent: 'jcode',
        sessionId: id,
        recordId: 'answer:0'
      })
    ])
  })

  it('refuses a snapshot whose id and file name are another session', async () => {
    await writeFile(
      join(dir, 'session_other_1_abc.json'),
      JSON.stringify({ id: 'session_other_1_abc', working_dir: dir, messages: [] })
    )
    const imported = await prepareJcodeImport(
      id,
      { filePath: join(dir, 'session_other_1_abc.json') },
      LEGACY_IMPORT_BLOCK_LIMITS,
      MAX_LEGACY_IMPORT_RETAINED_BYTES
    )
    expect(imported).toMatchObject({
      ok: false,
      error: 'The saved conversation does not match the requested provider identity.'
    })
  })

  it('reports an empty snapshot as sourceEmpty', async () => {
    await writeSnapshot({ id, working_dir: dir, messages: [] })
    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported).toMatchObject({ ok: true, items: [], sourceEmpty: true })
  })

  it('refuses a snapshot whose message history is not an array', async () => {
    await writeSnapshot({ id, working_dir: dir, messages: 'corrupt' })
    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported).toMatchObject({
      ok: false,
      error: 'The saved conversation has invalid message history.'
    })
  })

  it('applies journal appends the snapshot does not contain yet', async () => {
    await writeSnapshot({
      id,
      working_dir: dir,
      messages: [
        { id: 'prompt', role: 'user', content: [{ type: 'text', text: 'first' }] },
        { id: 'answer', role: 'assistant', content: [{ type: 'text', text: 'one' }] }
      ]
    })
    await writeFile(
      join(dir, `${id}.journal.jsonl`),
      [
        JSON.stringify({
          append_messages: [
            { id: 'answer', role: 'assistant', content: [{ type: 'text', text: 'one' }] },
            { id: 'prompt-2', role: 'user', content: [{ type: 'text', text: 'second' }] },
            { id: 'answer-2', role: 'assistant', content: [{ type: 'text', text: 'two' }] }
          ]
        })
      ].join('\n')
    )

    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported.ok).toBe(true)
    if (!imported.ok) {
      return
    }
    expect(imported.items.map((item) => item.identity)).toEqual([
      { provider: 'legacy', agent: 'jcode', sessionId: id, recordId: 'prompt:0' },
      { provider: 'legacy', agent: 'jcode', sessionId: id, recordId: 'answer:0' },
      { provider: 'legacy', agent: 'jcode', sessionId: id, recordId: 'prompt-2:0' },
      { provider: 'legacy', agent: 'jcode', sessionId: id, recordId: 'answer-2:0' }
    ])
    expect(imported.forkTipItemIds).toEqual([
      agentJournalItemKey({
        provider: 'legacy',
        agent: 'jcode',
        sessionId: id,
        recordId: 'answer-2:0'
      })
    ])
  })

  it('refuses history that exceeds the combined retention budget', async () => {
    const text = 'x'.repeat(600)
    await writeSnapshot({
      id,
      working_dir: dir,
      messages: [
        { id: 'prompt-1', role: 'user', content: text },
        { id: 'answer-1', role: 'assistant', content: text }
      ]
    })
    await writeFile(
      join(dir, `${id}.journal.jsonl`),
      JSON.stringify({
        append_messages: [
          { id: 'prompt-2', role: 'user', content: text },
          { id: 'answer-2', role: 'assistant', content: text }
        ]
      })
    )

    const imported = await prepareJcodeImport(
      id,
      { filePath: join(dir, `${id}.json`) },
      LEGACY_IMPORT_BLOCK_LIMITS,
      2_000
    )
    expect(imported).toMatchObject({
      ok: false,
      error: 'The saved conversation is too large to import.'
    })
  })

  it('parses JSON-string tool input and keeps an error result', async () => {
    await writeSnapshot({
      id,
      working_dir: dir,
      messages: [
        {
          id: 'call',
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'tool-1', name: 'write', input: '{"path":"a.txt"}' },
            { type: 'tool_result', tool_use_id: 'tool-1', content: 'denied', is_error: true },
            { type: 'image', media_type: 'image/png', data: 'AAAA' }
          ]
        }
      ]
    })
    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported.ok).toBe(true)
    if (!imported.ok) {
      return
    }
    expect(imported.items.map((item) => item.body)).toEqual([
      {
        kind: 'tool-call',
        name: 'write',
        input: { path: 'a.txt' },
        callId: 'tool-1',
        state: 'completed'
      },
      {
        kind: 'message',
        role: 'tool',
        blocks: [{ type: 'tool-result', output: 'denied', isError: true, callId: 'tool-1' }]
      }
    ])
    expect(imported.forkTipItemIds).toBeUndefined()
  })

  it('keeps base64 image data out of an image-only tool result', async () => {
    await writeSnapshot({
      id,
      working_dir: dir,
      messages: [
        {
          id: 'result',
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tool-1',
              content: [{ type: 'image', media_type: 'image/png', data: 'QUJDREVGRw==' }]
            }
          ]
        }
      ]
    })
    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported.ok).toBe(true)
    if (!imported.ok) {
      return
    }
    expect(imported.items.map((item) => item.body)).toEqual([
      {
        kind: 'message',
        role: 'tool',
        blocks: [{ type: 'tool-result', output: '[image omitted]', callId: 'tool-1' }]
      }
    ])
    expect(JSON.stringify(imported.items)).not.toContain('QUJDREVGRw')
  })

  it('keeps array-shaped tool output beyond the title limit', async () => {
    const output = 'x'.repeat(200)
    await writeSnapshot({
      id,
      working_dir: dir,
      messages: [
        {
          id: 'result',
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tool-1',
              content: [{ type: 'text', text: output }]
            }
          ]
        }
      ]
    })
    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported.ok).toBe(true)
    if (!imported.ok) {
      return
    }
    expect(imported.items.map((item) => item.body)).toEqual([
      {
        kind: 'message',
        role: 'tool',
        blocks: [{ type: 'tool-result', output, callId: 'tool-1' }]
      }
    ])
  })

  it('preserves string tool output exactly, including whitespace and empty strings', async () => {
    await writeSnapshot({
      id,
      working_dir: dir,
      messages: [
        {
          id: 'spaced',
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: '  keep\n' }]
        },
        {
          id: 'empty',
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tool-2', content: '' }]
        }
      ]
    })
    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported.ok).toBe(true)
    if (!imported.ok) {
      return
    }
    expect(imported.items.map((item) => item.body)).toEqual([
      {
        kind: 'message',
        role: 'tool',
        blocks: [{ type: 'tool-result', output: '  keep\n', callId: 'tool-1' }]
      },
      {
        kind: 'message',
        role: 'tool',
        blocks: [{ type: 'tool-result', output: '', callId: 'tool-2' }]
      }
    ])
  })

  it('skips system reminders and accepts a snapshot without a cwd', async () => {
    await writeSnapshot({
      id,
      messages: [
        {
          id: 'scheduled',
          role: 'user',
          content: [{ type: 'text', text: '[Scheduled task] run' }]
        },
        { id: 'system', role: 'system', content: 'ignore me' },
        { id: 'prompt', role: 'user', content: 'hello' }
      ]
    })
    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported).toMatchObject({ ok: true })
    if (!imported.ok) {
      return
    }
    expect(imported.items).toHaveLength(1)
    expect(imported.items[0]?.identity).toMatchObject({
      provider: 'legacy',
      agent: 'jcode',
      recordId: 'prompt:0'
    })
  })

  it('refuses a snapshot whose stored id differs even when its file name matches', async () => {
    await writeSnapshot({
      id: 'session_other_1_abc',
      working_dir: dir,
      messages: []
    })
    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported).toMatchObject({
      ok: false,
      error: 'The saved conversation does not match the requested provider identity.'
    })
  })

  it('refuses a snapshot saved for another workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'jcode-other-'))
    try {
      await writeSnapshot({ id, working_dir: outside, messages: [] })
      const imported = await prepareJcodeImport(
        id,
        {
          filePath: join(dir, `${id}.json`),
          source: { providerSessionId: id, workspaceCwd: dir }
        },
        LEGACY_IMPORT_BLOCK_LIMITS,
        MAX_LEGACY_IMPORT_RETAINED_BYTES
      )
      expect(imported.ok).toBe(false)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('imports a snapshot saved in a workspace subfolder once adoption resolves that folder', async () => {
    const subfolder = join(dir, 'packages', 'app')
    await mkdir(subfolder, { recursive: true })
    await writeSnapshot({
      id,
      working_dir: subfolder,
      messages: [{ id: 'prompt', role: 'user', content: 'hello' }]
    })
    const imported = await prepareJcodeImport(
      id,
      {
        filePath: join(dir, `${id}.json`),
        source: { providerSessionId: id, workspaceCwd: subfolder }
      },
      LEGACY_IMPORT_BLOCK_LIMITS,
      MAX_LEGACY_IMPORT_RETAINED_BYTES
    )
    expect(imported.ok).toBe(true)
  })

  it('refuses a snapshot larger than the retained-history budget before reading it', async () => {
    const filePath = join(dir, `${id}.json`)
    await writeFile(filePath, '{}')
    await truncate(filePath, MAX_LEGACY_IMPORT_RETAINED_BYTES + 1)
    const imported = await prepare(filePath)
    expect(imported).toMatchObject({
      ok: false,
      error: 'The saved conversation is too large to import.'
    })
  })

  it('bounds a long text block with the journal truncation marker', async () => {
    await writeSnapshot({
      id,
      working_dir: dir,
      messages: [
        { id: 'long', role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(20_000) }] }
      ]
    })
    const imported = await prepare(join(dir, `${id}.json`))
    expect(imported.ok).toBe(true)
    if (!imported.ok) {
      return
    }
    const body = imported.items[0]?.body
    expect(body?.kind).toBe('message')
    const block = body?.kind === 'message' ? body.blocks[0] : undefined
    const text = block?.type === 'text' ? block.text : null
    expect(text).toContain('[Orca: output truncated')
    expect(text?.length).toBeLessThan(20_000)
  })
})
