import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { claudeMessageWithoutSyntheticText } from './claude-internal-message-content'
import { claudeTranscriptRowFrame } from '../../transcripts/claude-local-command-reply'
import { claudeConversationForkBoundary } from '../../transcripts/claude-conversation-fork-boundary'
import { isCompletedClaudeTurn } from '../../../../shared/agent-hook-listener/providers/claude/transcripts/claude-completed-turn'
import { extractAssistantTextFromLine } from '../../../../shared/agent-hook-listener/transcript-entry-text'
import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { decodeClaudeTurnLifecycle } from '../../../native-chat/transcript-decoding/transcript-turn-lifecycle'
import {
  consumeClaudeSessionLine,
  createClaudeSessionParseState
} from '../../../ai-vault/scanners/claude/session-scanner-primary-parsers'

const ZERO_USAGE = {
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0
}

type SyntheticOverrides = Record<string, unknown> & {
  message?: Record<string, unknown>
}

function syntheticRow(overrides: SyntheticOverrides = {}): Record<string, unknown> {
  const { message: messageOverrides, ...rest } = overrides
  return {
    type: 'assistant',
    uuid: 'synth-1',
    parentUuid: 'int-1',
    sessionId: 'session-1',
    session_id: 'session-1',
    parent_tool_use_id: null,
    timestamp: '2026-12-05T16:40:18.432Z',
    isSidechain: false,
    isApiErrorMessage: false,
    message: {
      id: 'msg-synth-1',
      type: 'message',
      role: 'assistant',
      model: '<synthetic>',
      stop_reason: 'stop_sequence',
      stop_sequence: '',
      usage: ZERO_USAGE,
      content: [{ type: 'text', text: 'No response requested.' }],
      ...messageOverrides
    },
    ...rest
  }
}

function syntheticStoreEntry(uuid: string, parentUuid: string): SessionStoreEntry {
  return {
    type: 'assistant',
    uuid,
    parentUuid,
    sessionId: 'session-1',
    isSidechain: false,
    isApiErrorMessage: false,
    message: {
      id: `msg-${uuid}`,
      type: 'message',
      role: 'assistant',
      model: '<synthetic>',
      stop_reason: 'stop_sequence',
      stop_sequence: '',
      usage: ZERO_USAGE,
      content: [{ type: 'text', text: 'No response requested.' }]
    }
  }
}

describe('claude synthetic no-response message filtering', () => {
  it.each([
    ['resume repair (stop_sequence + zero usage)', syntheticRow()],
    [
      'quiet-turn close (end_turn + closesQuietTurn)',
      syntheticRow({
        closesQuietTurn: true,
        message: {
          stop_reason: 'end_turn',
          stop_sequence: '',
          content: [{ type: 'text', text: 'No response requested.', citations: null }]
        }
      })
    ],
    [
      'quiet-turn empty closer',
      syntheticRow({
        closesQuietTurn: true,
        message: {
          stop_reason: 'end_turn',
          stop_sequence: '',
          content: [{ type: 'text', text: '', citations: null }]
        }
      })
    ],
    [
      'nullable error fields and null stop metadata',
      syntheticRow({
        error: null,
        apiError: null,
        api_error: null,
        apiErrorStatus: null,
        api_error_status: null,
        message: { stop_reason: null, stop_sequence: null }
      })
    ],
    [
      'omitted or partial zero usage',
      syntheticRow({ message: { usage: { input_tokens: 0, output_tokens: 0 } } })
    ],
    [
      'absent usage with string content',
      syntheticRow({ message: { usage: undefined, content: 'No response requested.' } })
    ]
  ])('drops synthetic %s', (_label, row) => {
    expect(claudeMessageWithoutSyntheticText(row)).toBeNull()
  })

  it('preserves real model replies, API errors, live/replayed local commands, and non-text siblings', () => {
    const realReply = syntheticRow({
      message: { model: 'claude-opus-4-6', stop_reason: 'end_turn', stop_sequence: null }
    })
    expect(claudeMessageWithoutSyntheticText(realReply)).toBe(realReply)

    const rateLimitError = syntheticRow({ isApiErrorMessage: true, error: 'rate_limit' })
    expect(claudeMessageWithoutSyntheticText(rateLimitError)).toBe(rateLimitError)

    const liveCommand = syntheticRow({
      local_command_source: '<local-command-stdout>No response requested.</local-command-stdout>',
      message: { stop_reason: 'end_turn', stop_sequence: null }
    })
    expect(claudeMessageWithoutSyntheticText(liveCommand)).toBe(liveCommand)

    const replayedRecap = claudeTranscriptRowFrame({
      type: 'system',
      subtype: 'local_command',
      uuid: 'recap-1',
      sessionId: 'session-1',
      commandRun: { command: 'recap' },
      content: '<local-command-stdout>No response requested.</local-command-stdout>'
    })
    expect(replayedRecap).not.toBeNull()

    const withToolUse = syntheticRow({
      message: {
        content: [
          { type: 'text', text: 'No response requested.' },
          { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/tmp/a' } }
        ]
      }
    })
    const stripped = claudeMessageWithoutSyntheticText(withToolUse)
    const strippedMessage = stripped && isRecord(stripped.message) ? stripped.message : null
    expect(strippedMessage?.content).toEqual([
      { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/tmp/a' } }
    ])
  })

  it('keeps interrupted lifecycle, hook text, continuation, and AI Vault metadata clean across Esc resume repair', () => {
    const toolUse = JSON.stringify({
      type: 'assistant',
      uuid: 'a-1',
      parentUuid: 'u-0',
      sessionId: 'session-1',
      timestamp: '2026-12-05T16:40:16.286Z',
      message: {
        id: 'msg-1',
        role: 'assistant',
        model: 'claude-opus-4-6',
        stop_reason: 'tool_use',
        content: [
          { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 30' } }
        ],
        usage: {
          input_tokens: 10,
          output_tokens: 20,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0
        }
      }
    })
    const interrupted = JSON.stringify({
      type: 'user',
      uuid: 'u-int',
      parentUuid: 'u-res',
      interruptedMessageId: 'msg-1',
      sessionId: 'session-1',
      timestamp: '2026-12-05T16:40:16.798Z',
      message: {
        role: 'user',
        content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }]
      }
    })
    const repair = syntheticRow()
    const repairLine = JSON.stringify(repair)

    expect(decodeClaudeTurnLifecycle(interrupted, 'f-int')?.state).toBe('interrupted')
    expect(decodeClaudeTurnLifecycle(repairLine, 'f-synth')).toBeNull()
    expect(extractAssistantTextFromLine(repairLine)).toBeUndefined()
    expect(isCompletedClaudeTurn(repair)).toBe(false)

    const state = createClaudeSessionParseState({
      path: '/tmp/session-1.jsonl',
      mtimeMs: 1,
      modifiedAt: '2026-12-05T16:40:18.432Z',
      sizeBytes: 100
    })
    consumeClaudeSessionLine(state, toolUse)
    consumeClaudeSessionLine(state, interrupted)
    consumeClaudeSessionLine(state, repairLine)
    expect(state.accumulator.model).toBe('claude-opus-4-6')
    expect(
      state.accumulator.previewMessages.some((m) => m.text.includes('No response requested.'))
    ).toBe(false)
  })

  it('evaluates fork-boundary completion from the latest non-repair row while keeping the copy boundary', () => {
    const promptEntry: SessionStoreEntry = {
      type: 'user',
      uuid: 'p1',
      parentUuid: null,
      sessionId: 'session-1',
      isSidechain: false,
      message: { role: 'user', content: 'hello' }
    }
    const entries: SessionStoreEntry[] = [
      promptEntry,
      {
        type: 'assistant',
        uuid: 'a1',
        parentUuid: 'p1',
        sessionId: 'session-1',
        isSidechain: false,
        message: {
          id: 'msg-1',
          role: 'assistant',
          model: 'claude-opus-4-6',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'real answer' }]
        }
      },
      syntheticStoreEntry('synth-after-end', 'a1')
    ]
    expect(
      claudeConversationForkBoundary(entries, {
        selectedItemId: 'a1',
        settled: false,
        throughMessage: { sessionId: 'session-1', uuid: 'a1' }
      })
    ).toBe('synth-after-end')

    const interruptedEntries: SessionStoreEntry[] = [
      promptEntry,
      {
        type: 'assistant',
        uuid: 'a-tool',
        parentUuid: 'p1',
        sessionId: 'session-1',
        isSidechain: false,
        message: {
          id: 'msg-tool',
          role: 'assistant',
          model: 'claude-opus-4-6',
          stop_reason: 'tool_use',
          content: [
            { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'sleep 30' } }
          ]
        }
      },
      {
        type: 'user',
        uuid: 'u-res',
        parentUuid: 'a-tool',
        sessionId: 'session-1',
        isSidechain: false,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              content: '[Tool call interrupted]',
              is_error: true
            }
          ]
        }
      },
      syntheticStoreEntry('synth-after-int', 'u-res')
    ]
    expect(() =>
      claudeConversationForkBoundary(interruptedEntries, {
        selectedItemId: 'a-tool',
        settled: false,
        rootMessage: { sessionId: 'session-1', uuid: 'p1' },
        throughMessage: { sessionId: 'session-1', uuid: 'a-tool' }
      })
    ).toThrow(/hasn't finished/)
  })
})
