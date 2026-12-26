import { describe, expect, it } from 'vitest'
import { AcpAgentError } from '../transport/acp-errors'
import { VIBE_ACP_DIALECT } from './vibe-dialect'

describe('Vibe dialect', () => {
  it('advertises form elicitation only', () => {
    expect(VIBE_ACP_DIALECT.clientCapabilities).toEqual({ elicitation: { form: {} } })
  })

  it('request returns undefined for non-permission methods', () => {
    const result = VIBE_ACP_DIALECT.request?.('some/other_method', {})
    expect(result).toBeUndefined()
  })

  it('request returns undefined for malformed permission params', () => {
    const result = VIBE_ACP_DIALECT.request?.('session/request_permission', { nope: true })
    expect(result).toBeUndefined()
  })

  it('request falls back to the toolCallId when no action line matches (vibe-acp 3.1.x sends no content)', () => {
    const result = VIBE_ACP_DIALECT.request?.('session/request_permission', {
      sessionId: 'session-1',
      requestId: 'req-1',
      toolCall: {
        toolCallId: 'shell',
        name: 'shell',
        status: 'pending',
        content: [{ type: 'content', content: { type: 'text', text: 'some other text' } }]
      },
      options: []
    })
    expect(result?.body).toMatchObject({ kind: 'approval', description: 'shell' })
  })

  it('request falls back to the toolCall title when no action line matches and no content is sent', () => {
    const result = VIBE_ACP_DIALECT.request?.('session/request_permission', {
      sessionId: 'session-1',
      requestId: 'req-1',
      toolCall: {
        toolCallId: 'call-1',
        title: 'Run shell command',
        status: 'pending'
      },
      options: []
    })
    expect(result?.body).toMatchObject({ kind: 'approval', description: 'Run shell command' })
  })

  it('request presents the approval name from session/request_permission', () => {
    const result = VIBE_ACP_DIALECT.request?.('session/request_permission', {
      sessionId: 'session-1',
      requestId: 'req-1',
      toolCall: {
        toolCallId: 'call-1',
        name: 'shell',
        status: 'pending',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: 'Requesting approval to run: echo hello' }
          }
        ]
      },
      options: []
    })
    expect(result?.body).toMatchObject({ kind: 'approval', description: 'run: echo hello' })
  })

  it('request truncates a long approval name to 512 characters', () => {
    const longCommand = `run: ${'x'.repeat(600)}`
    const result = VIBE_ACP_DIALECT.request?.('session/request_permission', {
      sessionId: 'session-1',
      toolCall: {
        toolCallId: 'call-1',
        content: [
          {
            type: 'content',
            content: { type: 'text', text: `Requesting permission to ${longCommand}` }
          }
        ]
      },
      options: []
    })
    if (result?.body.kind !== 'approval') {
      throw new Error('expected an approval body')
    }
    expect(result.body.description).toHaveLength(512)
  })

  it('promptFailure maps the JSON-RPC cancel code to a cancelled turn', () => {
    const result = VIBE_ACP_DIALECT.promptFailure?.(
      new AcpAgentError(-32800, 'Request cancelled'),
      0
    )
    expect(result?.stopReason).toBe('cancelled')
  })

  it('promptFailure does not trust the message text: only the reserved cancel code counts', () => {
    for (const message of ['Cancelled by user', 'canceled by the user']) {
      const result = VIBE_ACP_DIALECT.promptFailure?.(new AcpAgentError(-32000, message), 0)
      expect(result).toBeUndefined()
    }
  })

  it('promptFailure leaves other errors to the default handling', () => {
    for (const message of [
      'rate limited',
      'cannot cancel: rate limit exceeded',
      'task cancelled by hook'
    ]) {
      const result = VIBE_ACP_DIALECT.promptFailure?.(new AcpAgentError(-32000, message), 0)
      expect(result).toBeUndefined()
    }
  })

  it('promptFailure maps -31001 to a rate-limited turn, with the allowance reset when given', () => {
    const at = Date.parse('2026-12-12T12:00:00Z')
    const usage = VIBE_ACP_DIALECT.promptFailure?.(
      new AcpAgentError(-31001, "You're out of Vibe allowance.", {
        reason: 'usage_limit',
        resetAt: '2026-12-20T00:00:00+00:00'
      }),
      at
    )
    expect(usage).toEqual({
      stopReason: 'rate_limit',
      usageLimit: { resetsAt: Date.parse('2026-12-20T00:00:00Z') }
    })
    const rate = VIBE_ACP_DIALECT.promptFailure?.(
      new AcpAgentError(-31001, 'Rate limit exceeded.', { provider: 'mistral' }),
      at
    )
    expect(rate).toEqual({ stopReason: 'rate_limit' })
  })

  it('promptFailure drops an unreadable allowance reset but keeps the rate limit', () => {
    const result = VIBE_ACP_DIALECT.promptFailure?.(
      new AcpAgentError(-31001, 'out of allowance', { reason: 'usage_limit', resetAt: 'soon' }),
      0
    )
    expect(result).toEqual({ stopReason: 'rate_limit' })
  })

  const writeDiff = (rawOutput?: unknown) =>
    VIBE_ACP_DIALECT.normalizeToolUpdate?.({
      toolCallId: 'call-1',
      content: [{ type: 'diff', path: '/repo/a.txt', oldText: null, newText: 'new' }],
      ...(rawOutput === undefined ? {} : { rawOutput })
    })?.content?.[0]

  it('normalizeToolUpdate diffs an overwrite from the content the write replaced', () => {
    expect(writeDiff({ file_existed: true, previous_content: 'old' })).toMatchObject({
      oldText: 'old'
    })
  })

  it('normalizeToolUpdate keeps a created file as created', () => {
    expect(VIBE_ACP_DIALECT.diffNullOldTextIsNewFile).toBe(true)
    expect(writeDiff({ file_existed: false })).toMatchObject({ oldText: null })
  })

  it('normalizeToolUpdate diffs from empty while the write is unreported or its old text unreadable', () => {
    expect(writeDiff()).toMatchObject({ oldText: '' })
    expect(writeDiff({ file_existed: true })).toMatchObject({ oldText: '' })
  })

  it('normalizeToolUpdate leaves diffs that carry old text unchanged', () => {
    const update = {
      toolCallId: 'call-1',
      content: [{ type: 'diff' as const, path: '/repo/a.txt', oldText: 'a', newText: 'b' }]
    }
    expect(VIBE_ACP_DIALECT.normalizeToolUpdate?.(update)).toBe(update)
  })

  it('toolName reads the tool name vibe-acp puts in _meta', () => {
    expect(
      VIBE_ACP_DIALECT.toolName?.({
        toolCallId: 'call-1',
        _meta: { tool_name: 'write_file', effect_kind: 'file_write' }
      })
    ).toBe('write_file')
    expect(VIBE_ACP_DIALECT.toolName?.({ toolCallId: 'call-1' })).toBeUndefined()
  })

  it('skillDescription tells skills from plain commands by their input hint', () => {
    expect(
      VIBE_ACP_DIALECT.skillDescription?.({
        name: 'review',
        description: 'Review the diff',
        input: { hint: 'instructions for the skill' }
      })
    ).toBe('Review the diff')
    expect(
      VIBE_ACP_DIALECT.skillDescription?.({ name: 'compact', description: 'Compact history' })
    ).toBeNull()
  })
})
