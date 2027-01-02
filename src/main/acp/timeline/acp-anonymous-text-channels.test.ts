import { describe, expect, it } from 'vitest'
import { GENERIC_ACP_DIALECT, type AcpDialect } from '../acp-dialects/acp-dialect'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpHistoryJournalOverlay } from '../history/acp-history-journal-overlay'
import { createProviderTimelineAssembler } from '../../native-chat/agent-session-timeline/provider-timeline-assembler'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { AcpTimelineTranslator } from './acp-timeline-translator'

function runUpdates(
  updates: readonly Record<string, unknown>[],
  options: {
    numbersMessages?: boolean
    dialect?: AcpDialect
    /** Announces this child session and sends the updates from it. */
    child?: string
    requestAfterIndex?: { index: number; toolCallId: string }
  } = {}
) {
  const overlay = new AcpHistoryJournalOverlay()
  const translator = new AcpTimelineTranslator({
    sessionId: 'sess-1',
    dialect: options.dialect ?? ANTIGRAVITY_ACP_DIALECT,
    ...(options.numbersMessages ? { numbersMessages: true } : {})
  })
  const assembler = createProviderTimelineAssembler({
    sink: overlay.sink,
    sessionId: 'chat-1',
    agent: 'antigravity',
    generation: 'gen-1',
    namespace: 'sess-1',
    schedule: () => () => {}
  })
  const apply = (events: readonly ProviderTimelineEvent[]) => {
    for (const event of events) {
      const result = assembler.apply(event)
      expect(result.admission.accepted).toBe(true)
      expect(result.dropped).toBeUndefined()
    }
  }
  apply(translator.openPrompt('prompt-1', 1).events)
  if (options.child) {
    const update = {
      sessionUpdate: 'subagent_update',
      sessionId: options.child,
      title: 'Child',
      state: { state: 'running' }
    }
    apply(translator.notification('session/update', { sessionId: 'sess-1', update }, 1))
  }
  const sessionId = options.child ?? 'sess-1'
  updates.forEach((update, index) => {
    apply(translator.notification('session/update', { sessionId, update }, index + 2))
    if (options.requestAfterIndex?.index === index) {
      const req = translator.request(
        'session/request_permission',
        {
          sessionId: 'sess-1',
          toolCall: {
            toolCallId: options.requestAfterIndex.toolCallId,
            title: 'Run subagent command'
          },
          options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }]
        },
        1
      )
      apply(req.events)
      const opened = req.events.find((event) => event.type === 'request.open')
      if (opened?.type === 'request.open') {
        apply([{ type: 'request.withdrawn', request: opened.request }])
      }
    }
  })
  apply(translator.promptResult('prompt-1', { stopReason: 'end_turn' }, updates.length + 2))
  assembler.dispose()
  return {
    translator,
    items: overlay.created(),
    messages: overlay.created().flatMap((item) => {
      if (item.body.kind !== 'message' || item.body.role === 'system') {
        return []
      }
      const text = item.body.blocks
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('')
      return [{ role: item.body.role, text }]
    })
  }
}

const message = (text: string) => ({
  sessionUpdate: 'agent_message_chunk',
  content: { type: 'text', text }
})
const thought = (text: string) => ({
  sessionUpdate: 'agent_thought_chunk',
  content: { type: 'text', text }
})

it('keeps every change a call made to one file', () => {
  const diff = (oldText: string, newText: string) => ({
    type: 'diff',
    path: '/a.ts',
    oldText,
    newText
  })
  const { items } = runUpdates([
    {
      sessionUpdate: 'tool_call',
      toolCallId: 't',
      title: 'Edit',
      status: 'completed',
      content: [diff('one\n', 'ONE\n'), diff('two\n', 'TWO\n')]
    }
  ])
  expect(items.flatMap(({ body }) => (body.kind === 'diff' ? [body.patch.head] : []))).toEqual([
    expect.stringMatching(/^-one\n\+ONE\n@@ .*\n-two\n\+TWO\n$/m)
  ])
})

describe('ACP anonymous text channel transitions', () => {
  it('keeps whitespace-only chunks between progress updates for an open tool', () => {
    const progress = { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'in_progress' }
    expect(
      runUpdates([
        message('Before.'),
        { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Search', status: 'in_progress' },
        message('Beam-F'),
        progress,
        message('iber'),
        { ...progress, content: [{ type: 'terminal', terminalId: 'term-1' }] },
        message(' '),
        { ...progress, content: [{ type: 'diff', path: '/a.ts', oldText: 'a', newText: 'b' }] },
        message('Coupling'),
        { ...message('Separate.'), messageId: 'another' },
        progress,
        message('After.')
      ]).messages
    ).toEqual([
      { role: 'assistant', text: 'Before.' },
      { role: 'assistant', text: 'Beam-Fiber Coupling' },
      { role: 'assistant', text: 'Separate.' },
      { role: 'assistant', text: 'After.' }
    ])
  })

  it('starts a new message on each channel switch instead of concatenating', () => {
    expect(
      runUpdates([message('A1'), thought('R1'), message('A2'), thought('R2')]).messages
    ).toEqual([
      { role: 'assistant', text: 'A1' },
      { role: 'reasoning', text: 'R1' },
      { role: 'assistant', text: 'A2' },
      { role: 'reasoning', text: 'R2' }
    ])
  })

  it("keeps a child's messages separate when only tool progress runs between them", () => {
    const progress = { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'in_progress' }
    expect(
      runUpdates(
        [
          { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Search', status: 'in_progress' },
          message('A'),
          progress,
          message('1'),
          progress,
          thought('T1'),
          progress,
          message('A2'),
          progress,
          thought('T2'),
          progress,
          message('A3'),
          { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Go on' } },
          progress,
          message('A4')
        ],
        { child: 'child-1' }
      ).messages
    ).toEqual([
      { role: 'assistant', text: 'A1' },
      { role: 'reasoning', text: 'T1' },
      { role: 'assistant', text: 'A2' },
      { role: 'reasoning', text: 'T2' },
      { role: 'assistant', text: 'A3' },
      { role: 'assistant', text: 'A4' }
    ])
  })

  it('closes the anonymous stream at a reply boundary without dropping the close', () => {
    const usage = { sessionUpdate: 'usage_update', used: 1, size: 10 }
    expect(runUpdates([message('Before.'), usage, message('After.')]).messages).toEqual([
      { role: 'assistant', text: 'Before.' },
      { role: 'assistant', text: 'After.' }
    ])
  })

  it('keeps linked and embedded resources of replies and tool results', () => {
    const link = { type: 'resource_link', uri: 'file:///my a&lt;.md', name: '__a[1]~~$.md' }
    const notes = { type: 'resource', resource: { uri: 'file:///notes.txt', text: 'Notes' } }
    const { items, messages } = runUpdates([
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't',
        title: 'Read',
        status: 'completed',
        content: [link, notes].map((content) => ({ type: 'content', content }))
      },
      message('See!'),
      { sessionUpdate: 'agent_message_chunk', content: link },
      { sessionUpdate: 'agent_message_chunk', content: notes }
    ])
    expect(messages).toEqual([
      {
        role: 'assistant',
        text: 'See! [&#95;&#95;a&#91;1&#93;&#126;&#126;&#36;.md](<file:///my%20a&#38;lt;.md>)\n\n```txt\nNotes\n```\n\n'
      }
    ])
    expect(items.map(({ body }) => body)).toContainEqual(
      expect.objectContaining({
        kind: 'tool-call',
        output: expect.objectContaining({ head: '__a[1]~~$.md (file:///my a&lt;.md)\nNotes' })
      })
    )
  })

  it.each([
    ['in the same update', [{ rawOutput: { stdout: 'Built' }, status: 'completed' }]],
    ['in an earlier update', [{ rawOutput: 'Built', content: [] }, { status: 'completed' }]]
  ])('keeps raw tool output sent with only a linked resource %s', (_name, updates) => {
    const content = [
      { type: 'content', content: { type: 'resource_link', uri: 'file:///a.md', name: 'a.md' } }
    ]
    const { items } = runUpdates([
      { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Build', status: 'in_progress' },
      ...updates.map((update) => ({
        sessionUpdate: 'tool_call_update',
        toolCallId: 't',
        content,
        ...update
      }))
    ])
    expect(items.map(({ body }) => body)).toContainEqual(
      expect.objectContaining({
        kind: 'tool-call',
        output: expect.objectContaining({ head: 'Built' })
      })
    )
  })

  it('lets an empty result replace the progress text of a call', () => {
    const { items } = runUpdates([
      {
        sessionUpdate: 'tool_call',
        toolCallId: 't',
        title: 'Build',
        status: 'in_progress',
        content: [{ type: 'content', content: { type: 'text', text: 'Waiting for lock...' } }]
      },
      { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed', rawOutput: '' }
    ])
    expect(items.map(({ body }) => body)).toContainEqual(
      expect.objectContaining({ kind: 'tool-call', output: expect.objectContaining({ head: '' }) })
    )
  })

  it('joins adjacent streamed text blocks in subagent tool updates without splitting words', () => {
    const { items } = runUpdates(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: 't',
          title: 'Agent',
          status: 'in_progress',
          rawInput: { prompt: 'Search papers' }
        },
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: 't',
          status: 'in_progress',
          content: [
            { type: 'content', content: { type: 'text', text: 'Research on Beam' } },
            { type: 'content', content: { type: 'text', text: '' } },
            { type: 'content', content: { type: 'text', text: '-F' } },
            { type: 'content', content: { type: 'text', text: 'iber Cou' } },
            { type: 'content', content: { type: 'text', text: 'pling\n' } },
            { type: 'content', content: { type: 'text', text: '1. In' } },
            { type: 'content', content: { type: 'text', text: '-orbit' } }
          ]
        }
      ],
      { dialect: GENERIC_ACP_DIALECT }
    )
    expect(items.map(({ body }) => body)).toContainEqual(
      expect.objectContaining({
        kind: 'tool-call',
        output: expect.objectContaining({ head: 'Research on Beam-Fiber Coupling\n1. In-orbit' })
      })
    )
  })

  it('keeps newline separators around non-text blocks in subagent tool content', () => {
    const { items } = runUpdates(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: 't',
          title: 'Agent',
          status: 'completed',
          rawInput: { prompt: 'Inspect' },
          content: [
            { type: 'content', content: { type: 'text', text: 'Part ' } },
            { type: 'content', content: { type: 'text', text: '1' } },
            { type: 'diff', path: 'a.txt', oldText: 'a', newText: 'b' },
            { type: 'content', content: { type: 'text', text: 'Part 2' } },
            { type: 'terminal', terminalId: 'term-1' },
            { type: 'content', content: { type: 'text', text: 'Part 3' } },
            { type: 'content', content: { type: 'image', data: 'abc', mimeType: 'image/png' } },
            { type: 'content', content: { type: 'text', text: 'Part 4' } },
            {
              type: 'content',
              content: { type: 'resource_link', uri: 'file:///a.md', name: 'a.md' }
            }
          ]
        }
      ],
      { dialect: GENERIC_ACP_DIALECT }
    )
    expect(items.map(({ body }) => body)).toContainEqual(
      expect.objectContaining({
        kind: 'tool-call',
        output: expect.objectContaining({
          head: 'Part 1\nPart 2\nPart 3\nPart 4\na.md (file:///a.md)'
        })
      })
    )
  })

  it('keeps newline separators between text blocks for ordinary non-subagent tools', () => {
    const { items } = runUpdates(
      [
        {
          sessionUpdate: 'tool_call',
          toolCallId: 't',
          title: 'Read',
          status: 'completed',
          content: [
            { type: 'content', content: { type: 'text', text: 'Line 1' } },
            { type: 'content', content: { type: 'text', text: 'Line 2' } }
          ]
        }
      ],
      { dialect: GENERIC_ACP_DIALECT }
    )
    expect(items.map(({ body }) => body)).toContainEqual(
      expect.objectContaining({
        kind: 'tool-call',
        output: expect.objectContaining({ head: 'Line 1\nLine 2' })
      })
    )
  })
})
