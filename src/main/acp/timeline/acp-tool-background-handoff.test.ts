import { expect, it } from 'vitest'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { AcpToolBackgroundHandoff } from './acp-tool-background-handoff'

it('never evicts active background tasks regardless of settled churn or concurrent active count', () => {
  const handoff = new AcpToolBackgroundHandoff()
  const input = { command: 'sleep 3600' }
  const body = { kind: 'tool-call' as const, name: 'schedule', input, state: 'running' as const }
  handoff.handoff('daemon-0', body, input, {})

  for (let i = 0; i < 600; i += 1) {
    handoff.handoff(`concurrent-${i}`, body, input, {})
  }
  for (let i = 0; i < 150; i += 1) {
    handoff.handoff(`short-${i}`, body, input, {})
    handoff.update(
      { toolCallId: `short-${i}`, status: 'completed' },
      GENERIC_ACP_DIALECT,
      1_000 + i,
      () => 'ok'
    )
  }

  expect(handoff.has('daemon-0')).toBe(true)
  expect(handoff.has('concurrent-0')).toBe(true)
  expect(
    handoff.update(
      { toolCallId: 'daemon-0', status: 'completed' },
      GENERIC_ACP_DIALECT,
      2_000,
      () => 'done'
    )
  ).toMatchObject({ taskId: 'daemon-0', state: 'done', summary: 'done' })
})
