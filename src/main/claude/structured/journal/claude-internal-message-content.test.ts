import { describe, expect, it } from 'vitest'
import { claudeMessageWithoutSyntheticText } from './claude-internal-message-content'
import { claudeTranscriptRowFrame } from '../../transcripts/claude-local-command-reply'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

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

describe('claude synthetic no-response message filtering', () => {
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
    const strippedMessage = stripped && isPlainRecord(stripped.message) ? stripped.message : null
    expect(strippedMessage?.content).toEqual([
      { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/tmp/a' } }
    ])
  })
})
