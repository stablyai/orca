import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decodeCodexTranscriptLine } from './transcript-line-decoders-codex'
import {
  applyAppend,
  createNativeChatMerger
} from '#shared/native-chat/transcript/streaming/native-chat-merge'
import { withoutRecordedCodexScripts } from '#shared/native-chat/tools/native-chat-codex-script-rows'
import { visibleNativeChatPendingSends } from '#shared/native-chat/transcript/pending-sends/native-chat-pending-sends'

function responseItem(payload: Record<string, unknown>): string {
  return JSON.stringify({ type: 'response_item', timestamp: '2026-01-01T00:00:00Z', payload })
}

it('keeps the completed Codex plan once beside its model-only response', () => {
  const lines = [
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { type: 'Plan', id: 'p1', text: '# Plan\n\nRun it.' }
      }
    }),
    responseItem({
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: '<proposed_plan># Plan\n\nRun it.</proposed_plan>' }]
    })
  ]
  expect(lines.flatMap((line) => decodeCodexTranscriptLine(line, 'fallback') ?? [])).toMatchObject([
    {
      id: 'p1',
      role: 'system',
      blocks: [{ type: 'text', presentation: 'plan-document', text: '# Plan\n\nRun it.' }]
    }
  ])
})

describe('Codex standalone generated images', () => {
  const PNG = 'iVBORw0KGgo='
  const completed = (item: Record<string, unknown>) =>
    JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item } })
  const decodeAll = (lines: string[]) =>
    applyAppend(
      createNativeChatMerger(),
      lines.flatMap((line, index) => decodeCodexTranscriptLine(line, `line-${index}`) ?? [])
    )

  it('decodes one row per generation in a paginated rollout, even within one page', () => {
    const paginated = [
      responseItem({ type: 'image_generation_call', id: 'ig_2', status: 'completed', result: PNG }),
      completed({ type: 'ImageGeneration', id: 'ig_2', status: 'completed', result: PNG })
    ].map((line, ordinal) => JSON.stringify({ ordinal, ...JSON.parse(line) }))
    const decoded = paginated.flatMap(
      (line, index) => decodeCodexTranscriptLine(line, `l${index}`) ?? []
    )
    expect(decoded.map((message) => message.id)).toEqual(['ig_2'])
  })

  it('fails closed on oversized or corrupt image data', () => {
    const [oversized, corrupt] = decodeAll([
      responseItem({
        type: 'image_generation_call',
        id: 'big',
        status: 'completed',
        result: 'A'.repeat(9000)
      }),
      responseItem({ type: 'image_generation_call', id: 'bad', status: 'completed', result: '%%%' })
    ])
    for (const message of [oversized, corrupt]) {
      expect(message?.blocks).toEqual([
        {
          type: 'text',
          text: 'Image generated: preview unavailable',
          presentation: 'image-operation'
        }
      ])
    }
    for (const item of [
      { type: 'Extension', kind: 'clock.sleep', id: 's', status: 'completed' },
      { type: 'ImageGeneration', id: 'g', result: PNG }
    ]) {
      expect(decodeCodexTranscriptLine(completed(item), 'x')).toBeNull()
    }
  })
})

describe('Codex question reply transcript rows', () => {
  const tagged = (body: string) =>
    `<send_user_message_question_reply>\n${body}\n</send_user_message_question_reply>`
  const decodedBlocks = (message: string) =>
    decodeCodexTranscriptLine(
      JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message } }),
      'reply'
    )?.blocks

  it.each([
    ['plain answer', 'Use main.', 'Use main.'],
    ['unclosed fence', '```ts\nconst a = 1', '```ts\nconst a = 1\n```'],
    ['list marker inside an unclosed fence', '```\n- ```', '```\n- ```\n```'],
    ['balanced fence in a list', '- ```ts\n  const a = 1\n  ```', '- ```ts\n  const a = 1\n  ```'],
    ['indented code that looks like a fence', '    ```', '    ```']
  ])('quotes each question above its answer: %s', (_name, answer, shown) => {
    const reply = tagged(
      JSON.stringify([
        { questionItemId: 'call_demo:0', question: 'Which\rbranch?', answer },
        { questionItemId: 'call_demo:1', question: 'Which tests?', answer: 'Unit tests.' }
      ])
    )
    expect(decodedBlocks(reply)).toEqual([
      { type: 'text', text: `> Which\n> branch?\n\n${shown}\n\n> Which tests?\n\nUnit tests.` }
    ])
  })

  it.each([tagged('{oops}'), tagged('[{"question":"Q","answer":""}]')])(
    'keeps a malformed reply as written: %s',
    (reply) => {
      expect(decodedBlocks(reply)).toEqual([{ type: 'text', text: reply }])
    }
  )
})

describe('Codex legacy prompts with attached images', () => {
  const PATH = '/tmp/shot one.png'
  // Codex writes both records for one legacy prompt.
  const decodePrompt = (message: string) =>
    [
      responseItem({
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: '<image name=[Image #1]>' },
          { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' },
          { type: 'input_text', text: '</image>' },
          { type: 'input_text', text: message }
        ]
      }),
      JSON.stringify({
        type: 'event_msg',
        timestamp: '2026-01-01T00:00:00Z',
        payload: { type: 'user_message', message, images: [], local_images: [PATH] }
      })
    ].flatMap((line, index) => decodeCodexTranscriptLine(line, `line-${index}`) ?? [])

  it.each([
    {
      message: '[Image #1] describe this',
      text: 'describe this',
      blocks: [
        { type: 'image-ref', path: PATH },
        { type: 'text', text: '[Image #1] describe this' }
      ]
    },
    {
      message: '[Image #1]',
      text: '',
      blocks: [
        { type: 'image-ref', path: PATH },
        { type: 'text', text: '[Image #1]' }
      ]
    },
    { message: '', text: '', blocks: [{ type: 'image-ref', path: PATH }] }
  ])(
    'keeps the image on one row that settles its send: "$message"',
    ({ message, text, blocks }) => {
      const decoded = decodePrompt(message)
      expect(decoded.map((row) => row.blocks)).toEqual([blocks])
      const pending = { id: 'send', text, imagePaths: [PATH], sentAt: 0, afterMessageId: null }
      expect(visibleNativeChatPendingSends([pending], decoded)).toEqual([])
    }
  )
})

it('keeps a completed prompt whose image has only a Codex file id', () => {
  const item = {
    type: 'UserMessage',
    id: 'u1',
    content: [{ type: 'image', file_id: 'file-synthetic-example' }]
  }
  const line = JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item } })
  expect(decodeCodexTranscriptLine(line, 'fallback')).toMatchObject({
    id: 'u1',
    role: 'user',
    blocks: [{ type: 'image-ref' }]
  })
})

it('reads a direct Codex command exit from the result header, never from stdout', () => {
  const header = (code: number) =>
    `Chunk ID: a3126f\nWall time: 0.0000 seconds\nProcess exited with code ${code}\nOriginal token count: 3\nOutput:\n`
  const result = (output: string) =>
    decodeCodexTranscriptLine(
      responseItem({ type: 'function_call_output', call_id: 'cmd', output }),
      'id'
    )?.blocks[0]
  const failure = `${header(7)}FAILED-7\n`
  expect(result(failure)).toEqual({
    type: 'tool-result',
    callId: 'cmd',
    output: failure,
    isError: true
  })
  expect(result(header(0) + failure)).not.toHaveProperty('isError')
})

it('reads a failed Codex shell_command from its Exit code header', () => {
  // Why: shell_command results start with `Exit code:`, not `Chunk ID:`, so failures showed a checkmark.
  const header = (code: number) => `Exit code: ${code}\nWall time: 1.2 seconds\nOutput:\n`
  const result = (output: string) =>
    decodeCodexTranscriptLine(
      responseItem({ type: 'function_call_output', call_id: 'cmd', output }),
      'id'
    )?.blocks[0]
  const failure = `${header(1)}FAIL auth.test.ts\n`
  expect(result(failure)).toMatchObject({ isError: true })
  expect(result(header(0) + failure)).not.toHaveProperty('isError')
})

// Codex 0.175+ renders untrusted additional context as a `function_call_output` with no call_id;
// it is an orphan that strict Responses upstreams refuse on replay (#99029).
it('drops a Codex tool output that names no call it answers', () => {
  const orphan = (payload: Record<string, unknown>) =>
    decodeCodexTranscriptLine(responseItem(payload), 'id')
  expect(
    orphan({
      type: 'function_call_output',
      id: 'fco_1',
      name: 'orca_mail',
      namespace: 'agent',
      output: 'mail'
    })
  ).toBeNull()
  expect(orphan({ type: 'function_call_output', call_id: '   ', output: 'mail' })).toBeNull()
  expect(orphan({ type: 'custom_tool_call_output', output: 'mail' })).toBeNull()
  expect(
    decodeCodexTranscriptLine(
      responseItem({ type: 'function_call_output', call_id: 'call_1', output: 'ok' }),
      'id'
    )
  ).toMatchObject({ role: 'tool' })
})

describe('Codex tools run from a script', () => {
  const lines = readFileSync(
    new URL('../../codex/__fixtures__/codex-rollout-a-0.162.1.jsonl', import.meta.url),
    'utf8'
  )
    .trim()
    .split('\n')

  it('shows a recorded command once, and its script only while nothing else does', () => {
    const rows = withoutRecordedCodexScripts(
      lines.flatMap((line, index) => decodeCodexTranscriptLine(line, `line-${index}`) ?? []),
      'codex'
    )
    const tools = rows.flatMap(({ blocks }) =>
      blocks.flatMap((block) =>
        block.type === 'tool-call'
          ? [block.name]
          : block.type === 'tool-result'
            ? [block.isError ? `error: ${block.output}` : block.output.split('\n')[0]]
            : []
      )
    )
    expect(tools).toEqual([
      'shell',
      "qa a'b",
      'shell',
      'shell',
      'exec',
      'Script completed',
      'exec',
      'aborted by user after 7.1s',
      'shell'
    ])
  })
  // The output wrapper and the CommandExecution/FileChange records follow the recorded rollouts.
  const finished = '{"chunk_id":"9f9623","wall_time_seconds":0.1,"exit_code":0,"output":"ok"}'
  const running = '{"chunk_id":"c78062","wall_time_seconds":1.0,"session_id":19050,"output":""}'
  const command = {
    type: 'CommandExecution',
    command: ['/bin/zsh', '-lc', 'pnpm test'],
    status: 'completed',
    aggregated_output: 'held back',
    exit_code: 0
  }
  const edit = {
    type: 'FileChange',
    status: 'completed',
    changes: { '/a.ts': { type: 'add', content: 'new\n' } }
  }

  it.each([
    ['a report of its own', "await tools.apply_patch('p');text('report')", [edit], 'report'],
    ['an empty result of its own', "await tools.exec_command(a);text('{}')", [command], '{}'],
    [
      'a shortened result',
      'const r=await tools.exec_command(a);r.output=r.output.slice(0,2);text(r)',
      [command],
      finished
    ],
    ['a silent loop', 'for (const c of cs) await tools.exec_command({cmd:c})', [command], ''],
    [
      'a loop',
      'for (const c of cs) text(await tools.exec_command({cmd:c}))',
      [command],
      `${finished}\n${finished}`
    ],
    [
      'a command still running',
      'text(await tools.exec_command(a));text(await tools.exec_command(b))',
      [command],
      `${finished}\n${running}`
    ]
  ])('keeps the script row for %s', (_name, input, items, printed) => {
    const lines = [
      responseItem({ type: 'custom_tool_call', call_id: 'call', name: 'exec', input }),
      ...items.map((item, index) =>
        JSON.stringify({
          type: 'event_msg',
          payload: { type: 'item_completed', item: { id: `exec-${index}`, ...item } }
        })
      ),
      responseItem({
        type: 'custom_tool_call_output',
        call_id: 'call',
        output: `Script completed\nWall time 0.1 seconds\nOutput:\n${printed}`
      })
    ]
    const decoded = lines.flatMap(
      (line, index) => decodeCodexTranscriptLine(line, `l-${index}`) ?? []
    )
    const rows = withoutRecordedCodexScripts(decoded, 'codex')

    expect(rows.map(({ id }) => id)).toEqual(['l-0', 'exec-0', 'l-2'])
    expect(JSON.stringify(rows)).not.toContain('held back')
  })
})

it('keeps a failed Codex turn as a notice without adding a reply or importing it twice', () => {
  const complete = (error: unknown) =>
    JSON.stringify({
      type: 'event_msg',
      payload: { type: 'task_complete', turn_id: 'turn', error }
    })
  const line = complete({ codex_error_info: 'usage_limit_exceeded', message: 'Limit reached.' })
  expect(decodeCodexTranscriptLine(line, 'id')).toMatchObject({
    role: 'system',
    blocks: [{ type: 'text', text: 'Limit reached.', tone: 'error' }]
  })
  expect(decodeCodexTranscriptLine(line, 'id', { historyImport: true })).toBeNull()
  expect(decodeCodexTranscriptLine(complete(null), 'id')).toBeNull()
})
