import { describe, expect, it } from 'vitest'
import type { AgentJournalStatusItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { CODEX_JOURNAL_ADMITTED } from './codex-structured-journal-contracts'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'
import { CodexTurnFailures } from './codex-turn-failures'

function runModelNotFound(
  error: Record<string, unknown>,
  options?: {
    via?: 'error' | 'completion'
    model?: () => string | undefined
  }
): AgentJournalStatusItem {
  const rows: AgentJournalStatusItem[] = []
  const failures = new CodexTurnFailures({
    ...(options?.model ? { model: options.model } : {}),
    activeTurn: () => 'turn-1',
    append: (_threadId, _payload, frame) => {
      rows.push(frame.body)
      return CODEX_JOURNAL_ADMITTED
    }
  })
  if (options?.via === 'completion') {
    failures.appendCompletion(
      { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed', error } },
      'thread-1',
      () => {}
    )
  } else {
    const payload = { threadId: 'thread-1', turnId: 'turn-1', willRetry: false, error }
    failures.appendTerminal('notification:error', payload, payload, 'thread-1')
  }
  expect(rows).toHaveLength(1)
  return rows[0]!
}

describe('CodexTurnFailures modelNotFound', () => {
  it('surfaces the rejected model ID from ChatGPT account modelNotFound notices and completions', () => {
    const error = {
      message: "The 'gpt-6' model is not supported when using Codex with a ChatGPT account.",
      codexErrorInfo: 'modelNotFound',
      additionalDetails: null
    }
    for (const via of ['error', 'completion'] as const) {
      const row = runModelNotFound(error, { via })
      expect(row.failure).toEqual({
        kind: 'modelUnavailable',
        detail: { text: 'gpt-6', audience: 'log' }
      })
      expect(row.text).toBe("Codex couldn't use gpt-6. Pick another model and send again.")
    }
  })

  it('extracts valid model IDs from quoted, unquoted, key-value, and additionalDetails phrasings', () => {
    const cases: readonly [Record<string, unknown>, string][] = [
      [
        {
          message: 'The model `gpt-6.3-astra` does not exist or you do not have access to it.',
          codexErrorInfo: 'modelNotFound'
        },
        'gpt-6.3-astra'
      ],
      [
        {
          message:
            'The "gpt-5.4-codex" model is not supported when using Codex with a ChatGPT account.',
          codexErrorInfo: 'modelNotFound'
        },
        'gpt-5.4-codex'
      ],
      [
        {
          message: "model 'openai/gpt-6:2026' not found",
          codexErrorInfo: 'modelNotFound'
        },
        'openai/gpt-6:2026'
      ],
      [
        {
          message: 'The model gpt-6.3-astra does not exist or you do not have access to it.',
          codexErrorInfo: 'modelNotFound'
        },
        'gpt-6.3-astra'
      ],
      [
        {
          message: 'Model not found: gpt-6.',
          codexErrorInfo: 'modelNotFound'
        },
        'gpt-6'
      ],
      [
        {
          message: 'Model unavailable',
          additionalDetails:
            "The 'gpt-6' model is not supported when using Codex with a ChatGPT account.",
          codexErrorInfo: 'modelNotFound'
        },
        'gpt-6'
      ],
      [
        {
          message: "Model gpt-6 does not exist. Use the 'gpt-5' model instead.",
          codexErrorInfo: 'modelNotFound'
        },
        'gpt-6'
      ],
      [
        {
          message: '`gpt-6` model is not supported.',
          codexErrorInfo: 'modelNotFound'
        },
        'gpt-6'
      ]
    ]

    for (const [error, expected] of cases) {
      const row = runModelNotFound(error)
      expect(row.failure).toEqual({
        kind: 'modelUnavailable',
        detail: { text: expected, audience: 'log' }
      })
      expect(row.text).toBe(`Codex couldn't use ${expected}. Pick another model and send again.`)
    }
  })

  it('omits detail and falls back to the selected model for untrusted prose, URLs, or empty text', () => {
    const messages = [
      '',
      'Model unavailable',
      'The selected model is not supported for your account.',
      "The selected model is not supported. Use model 'gpt-5' instead.",
      "Unavailable. Try the 'gpt-5' model instead.",
      'Unavailable. Try the `gpt-5` model instead.',
      "The 'not a valid model with spaces' model is not supported.",
      "The 'https://evil.example/login' model is not supported.",
      'The model `../etc/passwd` does not exist.',
      'The model `www.evil.example` does not exist.',
      `The model \`${'a'.repeat(129)}\` does not exist.`
    ]

    for (const message of messages) {
      const row = runModelNotFound({
        message,
        codexErrorInfo: 'modelNotFound',
        additionalDetails: null
      })
      expect(row.failure).toEqual({ kind: 'modelUnavailable' })
      expect(row.text).toBe(
        "Codex couldn't use the selected model. Pick another model and send again."
      )
    }
  })

  it('falls back to the session model on primary-thread failures when the message omits one', () => {
    const primaryFallback = runModelNotFound(
      { message: 'Model unavailable', codexErrorInfo: 'modelNotFound' },
      { model: () => 'gpt-6' }
    )
    expect(primaryFallback.failure).toEqual({
      kind: 'modelUnavailable',
      detail: { text: 'gpt-6', audience: 'log' }
    })
    expect(primaryFallback.text).toBe(
      "Codex couldn't use gpt-6. Pick another model and send again."
    )

    const prefersMessageModel = runModelNotFound(
      {
        message: "The 'gpt-6' model is not supported when using Codex with a ChatGPT account.",
        codexErrorInfo: 'modelNotFound'
      },
      { model: () => 'gpt-5.4' }
    )
    expect(prefersMessageModel.failure?.detail?.text).toBe('gpt-6')

    const rejectsUnsafeFallback = runModelNotFound(
      { message: 'Model unavailable', codexErrorInfo: 'modelNotFound' },
      { model: () => 'https://evil.example/phish' }
    )
    expect(rejectsUnsafeFallback.failure).toEqual({ kind: 'modelUnavailable' })

    const translatorRows: AgentJournalStatusItem[] = []
    const translator = createCodexJournalTranslator({
      primaryThreadId: () => 'primary-thread',
      model: () => 'gpt-5.4',
      sink: {
        appendItem: (_identity, body) => {
          if (body.kind === 'status') {
            translatorRows.push(body)
          }
        },
        appendTombstone: () => {},
        publish: () => {}
      }
    })
    translator.handle({
      type: 'notification',
      sessionId: 's1',
      threadId: 'child-thread',
      method: 'error',
      params: {
        threadId: 'child-thread',
        turnId: 'turn-child',
        willRetry: false,
        error: { message: 'Model unavailable', codexErrorInfo: 'modelNotFound' }
      }
    })
    translator.handle({
      type: 'notification',
      sessionId: 's1',
      threadId: 'primary-thread',
      method: 'error',
      params: {
        threadId: 'primary-thread',
        turnId: 'turn-primary',
        willRetry: false,
        error: { message: 'Model unavailable', codexErrorInfo: 'modelNotFound' }
      }
    })
    translator.dispose()

    expect(translatorRows).toHaveLength(2)
    expect(translatorRows[0]?.failure).toEqual({ kind: 'modelUnavailable' })
    expect(translatorRows[1]?.failure).toEqual({
      kind: 'modelUnavailable',
      detail: { text: 'gpt-5.4', audience: 'log' }
    })
  })
})
