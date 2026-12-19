import { expect, it } from 'vitest'
import { formatLegacyRelayCliResult } from './legacy-relay-cli-output'

it('preserves the committed relay question and Windows exit 75 in JSON', () => {
  const response = {
    id: 'req',
    ok: true as const,
    result: {
      messageId: 'q_42',
      answer: null,
      legacyCompatibility: {
        resumeRequired: true,
        resumeCommand: 'orca orchestration ask --resume q_42'
      }
    },
    _meta: { runtimeId: 'runtime' }
  }
  const result = formatLegacyRelayCliResult(
    { method: 'orchestration.ask', params: {} },
    response,
    { handle: 'term_worker', paneKey: 'pane', ptyId: 'pty' },
    new Map([['json', true]])
  )
  expect(result.exitCode).toBe(75)
  const envelope = JSON.parse(result.stdout)
  expect(envelope.result.pending).toBeUndefined()
  expect(envelope).toMatchObject({
    ok: true,
    result: {
      messageId: 'q_42',
      outcome: 'resume_required',
      legacyCompatibility: response.result.legacyCompatibility
    }
  })
})

it.each([{ messageId: 'q_42', pending: false }, { messageId: null }])(
  'keeps a non-resumable relay timeout from printing a resume command',
  (state) => {
    const result = formatLegacyRelayCliResult(
      { method: 'orchestration.ask', params: {} },
      {
        id: 'req',
        ok: true,
        result: { ...state, timedOut: true, answer: null },
        _meta: { runtimeId: 'runtime' }
      },
      { handle: 'term_worker', paneKey: 'pane', ptyId: 'pty' },
      new Map()
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).not.toContain('--resume')
  }
)
