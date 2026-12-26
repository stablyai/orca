import { describe, expect, it, vi } from 'vitest'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredPromptItem } from '../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  createChatAttachInputParser,
  dropLastCodePoint,
  type ChatAttachInputEvent
} from './chat-attach-input'
import { createPromptController, promptRenderKey } from './chat-attach-prompt-controller'
import {
  capTailLinesToRows,
  computeSettledPrefixCount,
  countVisualRows,
  formatJournalItemLines,
  indexSubmissionsByItemId,
  isAfterFlushedCursor,
  sanitizeTerminalText
} from './chat-attach-render'
import { isAmbiguousTransportError } from './chat-attach-rpc'

const item = (itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem => ({
  itemId,
  revision: 1,
  body,
  sequence: 1,
  sequenceIndex: 0,
  observedAt: 0
})

describe('chat-attach parser, security, and state-machine invariants', () => {
  it('parses split bracketed paste, CSI-u/Alt Enter, overflowing/private CSI, mouse, and astral code points', () => {
    const events: ChatAttachInputEvent[] = []
    const parser = createChatAttachInputParser((e) => events.push(e))
    parser.feed('\x1b[200')
    parser.feed('~line1\r\nline2\x1b[20')
    parser.feed('1~\r\x1b\r\x1b[13;2:1u\x1b[13;2:3u\x1b[<0;12;34M\x1b[?2004;1$y')
    parser.feed(`\x1b[${'9'.repeat(80)}m\x03\x04\x1b[A\x1b[B🚀`)
    parser.dispose()
    expect(events).toEqual([
      { type: 'paste', text: 'line1\nline2' },
      { type: 'enter', alt: false },
      { type: 'enter', alt: true },
      { type: 'enter', alt: true },
      { type: 'ctrl', key: 'c' },
      { type: 'ctrl', key: 'd' },
      { type: 'arrow', dir: 'up' },
      { type: 'arrow', dir: 'down' },
      { type: 'char', text: '🚀' }
    ])
    expect(dropLastCodePoint('a🚀')).toBe('a')
  })

  it('neutralizes OSC 52, CSI, C1 escapes, and tabs in rendered untrusted output', () => {
    const hostile = item('a2', {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'ok \x1b]52;c;YWJj\x07 \x1b[?2004l \x9b2J\tindented' }]
    })
    const rendered = formatJournalItemLines(hostile).join('\n')
    expect(rendered).not.toContain('\x1b]52')
    expect(rendered).not.toContain('\x1b[?2004l')
    expect(rendered).not.toContain('\x9b')
    expect(sanitizeTerminalText('a\tb')).toBe('a  b')
  })

  it('blocks allow options on unknown newer-host approval subjects and blocks unseen-prompt submissions', () => {
    const respondToApproval = vi.fn(async () => {})
    const respondToQuestion = vi.fn(async () => {})
    const onRenderNow = vi.fn()
    const ctrl = createPromptController({
      session: { cancel: async () => {}, respondToApproval, respondToQuestion },
      onRender: () => {},
      onRenderNow,
      onNotice: () => {},
      onDetach: () => {}
    })
    const pending = {
      state: 'pending' as const,
      selectedOptionId: null,
      resolvedBy: null,
      resolvedAt: null
    }
    const newerApproval: StructuredPromptItem = {
      itemId: 'ap-new',
      revision: 1,
      sequence: 1,
      sequenceIndex: 0,
      observedAt: 0,
      body: {
        kind: 'approval',
        title: 'Future action',
        detail: 'Opaque future payload',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulating a future host approval subject kind unknown to this build.
        subject: { kind: 'future-subject' } as never,
        options: [
          { id: 'allow', label: 'Allow', intent: 'allow_once' },
          { id: 'deny', label: 'Deny', intent: 'reject_once' }
        ],
        resolution: pending
      }
    }
    ctrl.handleKey(newerApproval, { type: 'enter', alt: false }, 'older:1:0')
    expect(onRenderNow).toHaveBeenCalledTimes(1)
    expect(respondToApproval).not.toHaveBeenCalled()

    ctrl.handleKey(newerApproval, { type: 'char', text: '1' }, promptRenderKey(newerApproval))
    expect(respondToApproval).toHaveBeenCalledWith(newerApproval, 'deny')
  })

  it('tracks settled scrollback prefix, monotonic sequence cursor, CJK row caps, and ambiguous errors', () => {
    const sub: AgentJournalSubmission = {
      clientMessageId: 'cm-1',
      fence: 1,
      payloadFingerprint: 'fp',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      submittedAt: 1,
      resolvedAt: null
    }
    const pendingUser = item(agentJournalSubmissionKey('cm-1'), {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'hi' }]
    })
    const subagentTool: AgentJournalRenderItem = {
      ...item('sub-tool', { kind: 'tool-call', name: 'Bash', input: {}, state: 'running' }),
      agentId: 'sub-1'
    }
    const staleApproval = item('stale-ap', {
      kind: 'approval',
      title: 'Old approval',
      detail: 'ls',
      options: [{ id: 'a', label: 'Allow', intent: 'allow_once' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    })
    const doneMsg = item('a1', {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text: 'Done' }]
    })

    expect(
      computeSettledPrefixCount([pendingUser], false, [], indexSubmissionsByItemId([sub]))
    ).toBe(0)
    expect(computeSettledPrefixCount([subagentTool, staleApproval, doneMsg], false, [])).toBe(3)
    expect(
      computeSettledPrefixCount([subagentTool, staleApproval, doneMsg], false, ['stale-ap'])
    ).toBe(1)

    const cur = { sequence: 10, sequenceIndex: 1 }
    expect(isAfterFlushedCursor({ sequence: 10, sequenceIndex: 1 }, cur)).toBe(false)
    expect(isAfterFlushedCursor({ sequence: 10, sequenceIndex: 2 }, cur)).toBe(true)
    expect(isAfterFlushedCursor({ sequence: 11, sequenceIndex: 0 }, cur)).toBe(true)
    expect(countVisualRows(capTailLinesToRows(['界'.repeat(30)], 10, 2), 10)).toBeLessThanOrEqual(2)

    expect(
      isAmbiguousTransportError(
        new RuntimeRpcFailureError({
          id: '1',
          ok: false,
          error: { code: 'invalid_params', message: 'bad' }
        })
      )
    ).toBe(false)
    expect(
      isAmbiguousTransportError(
        new RuntimeClientError('invalid_argument', 'too big', { requestSent: false })
      )
    ).toBe(false)
    expect(isAmbiguousTransportError(new RuntimeClientError('runtime_timeout', 'timed out'))).toBe(
      true
    )
    expect(
      isAmbiguousTransportError(
        new RuntimeRpcFailureError({
          id: '2',
          ok: false,
          error: { code: 'remote_runtime_unavailable', message: 'relay lost' }
        })
      )
    ).toBe(true)
  })
})
