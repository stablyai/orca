import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readWorkerTranscript } from './worker-transcript-read'

const narration = {
  type: 'thinking',
  thinking: 'Check the setup script in your terminal.',
  signature: 'CAQSFgoRCBIYAjgBQgluYXJyYXRpb24SAQA='
}
const reasoning = { type: 'thinking', thinking: 'Inspect prerequisites before proceeding.' }
const answer = { type: 'text', text: 'The environment is ready.' }
let directory: string | undefined

afterEach(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true })
    directory = undefined
  }
})

async function transcript(content: unknown[]) {
  directory = await mkdtemp(join(tmpdir(), 'orca-claude-worker-'))
  const transcriptPath = join(directory, 'session.jsonl')
  const prefix = jsonl({
    type: 'user',
    uuid: 'prompt',
    message: { role: 'user', content: 'Check the setup.' }
  })
  const reply = jsonl({
    type: 'assistant',
    uuid: 'reply',
    parentUuid: 'prompt',
    message: { role: 'assistant', content, stop_reason: 'end_turn' }
  })
  await writeFile(transcriptPath, prefix + reply)
  return {
    args: { agent: 'claude' as const, sessionId: 'session', transcriptPath, limit: 1 },
    replyOffset: Buffer.byteLength(prefix),
    endOffset: Buffer.byteLength(prefix + reply)
  }
}

function jsonl(record: object): string {
  return `${JSON.stringify(record)}\n`
}

it('keeps narration, reasoning and the answer of one record on both sides of the cursor', async () => {
  const { args, replyOffset, endOffset } = await transcript([narration, reasoning, answer])
  const expected = {
    ok: true,
    nextOffset: endOffset,
    messages: [
      {
        role: 'assistant',
        blocks: [
          {
            type: 'text',
            text: 'Check the setup script in your terminal.',
            presentation: 'narration'
          }
        ]
      },
      {
        role: 'reasoning',
        blocks: [{ type: 'text', text: 'Inspect prerequisites before proceeding.' }]
      },
      { role: 'assistant', blocks: [{ type: 'text', text: 'The environment is ready.' }] }
    ]
  }
  expect(await readWorkerTranscript(args)).toMatchObject({
    ...expected,
    turn: { state: 'completed', replyIndex: 2 }
  })
  const first = await readWorkerTranscript({ ...args, offset: 0 })
  expect(first).toMatchObject({ ok: true, nextOffset: replyOffset, limited: true })
  expect(await readWorkerTranscript({ ...args, offset: replyOffset })).toMatchObject(expected)
})

it.each([[narration], [narration, reasoning]].map((content) => ({ content })))(
  'does not treat terminal narration as a reply: $content.length block(s)',
  async ({ content }) => {
    const { args } = await transcript(content)
    const result = await readWorkerTranscript(args)
    expect(result.ok).toBe(true)
    expect(result.ok && result.turn).toBeUndefined()
  }
)
