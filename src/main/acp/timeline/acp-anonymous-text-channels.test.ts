import { describe, expect, it } from 'vitest'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { KIMI_ACP_DIALECT } from '../acp-dialects/kimi-dialect'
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
  updates.forEach((update, index) => {
    apply(translator.notification('session/update', { sessionId: 'sess-1', update }, index + 2))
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

const SUBAGENT_ID = 'f18fd385-022a-4987-a50a-3f0a8858b6d7'

describe('ACP anonymous text channel transitions', () => {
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

  it('coalesces consecutive chunks on the same channel', () => {
    expect(runUpdates([message('Hello '), message('world.')]).messages).toEqual([
      { role: 'assistant', text: 'Hello world.' }
    ])
  })

  it.each([false, true])(
    'keeps Kimi replies whole across empty thoughts (numbered=%s)',
    (numbersMessages) => {
      expect(
        runUpdates(
          [
            message('A'),
            thought(''),
            message('B'),
            { ...thought(''), messageId: null },
            message('C'),
            thought('Real reasoning'),
            message('D')
          ],
          { dialect: KIMI_ACP_DIALECT, numbersMessages }
        ).messages
      ).toEqual([
        { role: 'assistant', text: 'ABC' },
        { role: 'reasoning', text: 'Real reasoning' },
        { role: 'assistant', text: 'D' }
      ])
    }
  )

  it.each([false, true])(
    'saves one row per Kimi step and retry when every delta opens a block (numbered=%s)',
    (numbersMessages) => {
      const named = (messageId: string, update: ReturnType<typeof thought>) => ({
        ...update,
        messageId
      })
      expect(
        runUpdates(
          [
            named('thought_1_344_0', thought('Read ')),
            named('thought_1_344_1', thought('the ')),
            named('thought_1_344_12', thought('file.')),
            named('thought_1_344_1_0', thought('Retry ')),
            named('thought_1_344_1_1', thought('it.')),
            named('msg_1_344_1', message('Done.')),
            named('thought_1_345_0', thought('Next step.'))
          ],
          { dialect: KIMI_ACP_DIALECT, numbersMessages }
        ).messages
      ).toEqual([
        { role: 'reasoning', text: 'Read the file.' },
        { role: 'reasoning', text: 'Retry it.' },
        { role: 'assistant', text: 'Done.' },
        { role: 'reasoning', text: 'Next step.' }
      ])
    }
  )

  it('closes the anonymous stream at a reply boundary without dropping the close', () => {
    const usage = { sessionUpdate: 'usage_update', used: 1, size: 10 }
    expect(runUpdates([message('Before.'), usage, message('After.')]).messages).toEqual([
      { role: 'assistant', text: 'Before.' },
      { role: 'assistant', text: 'After.' }
    ])
  })

  it.each([false, true])(
    'keeps a parent Markdown reply whole across subagent tool, permission, and backgrounded command updates (numbersMessages=%s)',
    (numbersMessages) => {
      const subagentCallId = `${SUBAGENT_ID}:call_cmd_1`
      const result = runUpdates(
        [
          {
            sessionUpdate: 'tool_call',
            toolCallId: 'bg-exec',
            name: 'run_command',
            kind: 'execute',
            status: 'in_progress',
            title: 'sleep 5',
            rawInput: { CommandLine: 'sleep 5', WaitMsBeforeAsync: 500 }
          },
          message('Compare `alpha'),
          {
            sessionUpdate: 'tool_call',
            toolCallId: subagentCallId,
            name: 'run_command',
            kind: 'execute',
            status: 'pending',
            title: 'ls -la',
            rawInput: { CommandLine: 'ls -la' }
          },
          {
            sessionUpdate: 'tool_call_update',
            toolCallId: subagentCallId,
            status: 'completed',
            rawOutput: { combinedOutput: 'ok', exitCode: 0 }
          },
          {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'bg-exec',
            kind: 'execute',
            status: 'completed',
            rawOutput: { combinedOutput: 'bg done', exitCode: 0 }
          },
          message(', beta` and `gamma`.')
        ],
        { numbersMessages, requestAfterIndex: { index: 2, toolCallId: subagentCallId } }
      )

      expect(result.messages).toEqual([
        { role: 'assistant', text: 'Compare `alpha, beta` and `gamma`.' }
      ])
      const childTool = result.items.find(
        (item) => item.body.kind === 'tool-call' && item.body.callId === subagentCallId
      )
      expect(childTool).toMatchObject({
        linkage: { agentId: SUBAGENT_ID, producerKind: 'agent' },
        turnScope: { kind: 'thread' }
      })
      const childApproval = result.items.find((item) => item.body.kind === 'approval')
      expect(childApproval).toMatchObject({
        linkage: { agentId: SUBAGENT_ID, producerKind: 'agent' },
        turnScope: { kind: 'thread' }
      })
      // Tool-only child updates from the root stream must not fabricate live subagent dock entries.
      expect(result.translator.subagents.drainEvidence()).toEqual([])
      expect(result.translator.children.live()).toEqual([])
    }
  )

  it.each([false, true])(
    'still splits parent replies around normal parent tool calls (numbersMessages=%s)',
    (numbersMessages) => {
      const result = runUpdates(
        [
          message('Before call.'),
          {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_parent_1',
            name: 'read_file',
            kind: 'read',
            status: 'in_progress',
            title: 'read_file README.md'
          },
          {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_parent_1',
            status: 'completed'
          },
          message('After call.')
        ],
        { numbersMessages }
      )

      expect(result.messages).toEqual([
        { role: 'assistant', text: 'Before call.' },
        { role: 'assistant', text: 'After call.' }
      ])
    }
  )
})
