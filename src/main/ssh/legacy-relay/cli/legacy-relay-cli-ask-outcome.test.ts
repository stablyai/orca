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
