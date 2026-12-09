import { expect, it } from 'vitest'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { AcpToolBackgroundHandoff } from './acp-tool-background-handoff'

function settleFailedCommand(output: string): string | undefined {
  const input = { command: 'pnpm test' }
  const handoff = new AcpToolBackgroundHandoff()
  handoff.handoff('call-1', { kind: 'tool-call', name: 'bash', input, state: 'running' }, input, {})
  return handoff.update(
    { toolCallId: 'call-1', status: 'failed' },
    GENERIC_ACP_DIALECT,
    1_000,
    () => output
  )?.error
}

it('marks a cut report so its kept tail does not pass for the whole output', () => {
  const output = `Error: upstream rejected the request\n${'    at frame (src/tool.ts:12:5)\n'.repeat(400)}FAIL_MARKER`
  const error = settleFailedCommand(output) ?? ''

  expect(error.length).toBeLessThan(output.length)
  expect(error.startsWith('…')).toBe(true)
  expect(output.endsWith(error.slice(1))).toBe(true)
  expect(settleFailedCommand('FAIL_MARKER')).toBe('FAIL_MARKER')
})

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

it('bounds unverifiable idle holds while still allowing late completion to revise the task', () => {
  const handoff = new AcpToolBackgroundHandoff()
  const body = {
    kind: 'tool-call' as const,
    name: 'schedule',
    input: {},
    state: 'running' as const
  }
  handoff.handoff('sched-err', body, {}, {}, { unverifiable: true, at: 1_000 })

  const holdMs = 60 * 60_000
  expect(handoff.hasUnverified(1_000 + holdMs - 1)).toBe(true)
  // Progress refreshes the bounded hold.
  handoff.update(
    { toolCallId: 'sched-err', status: 'in_progress' },
    GENERIC_ACP_DIALECT,
    5_000,
    () => undefined
  )
  expect(handoff.hasUnverified(5_000 + holdMs - 1)).toBe(true)
  expect(handoff.hasUnverified(5_000 + holdMs)).toBe(false)

  // Fresh progress after expiry renews the bounded hold.
  handoff.update(
    { toolCallId: 'sched-err', status: 'in_progress' },
    GENERIC_ACP_DIALECT,
    5_000 + holdMs + 100,
    () => undefined
  )
  expect(handoff.hasUnverified(5_000 + holdMs + 100 + holdMs - 1)).toBe(true)
  expect(handoff.hasUnverified(5_000 + holdMs + 100 + holdMs)).toBe(false)

  // After expiry demotes the entry to bounded settled history, a late terminal update still revises it.
  expect(
    handoff.update(
      { toolCallId: 'sched-err', status: 'completed' },
      GENERIC_ACP_DIALECT,
      9_000,
      () => 'FIRED'
    )
  ).toMatchObject({ taskId: 'sched-err', state: 'done', summary: 'FIRED' })

  // Host reconciliation drops the hold immediately while still allowing late revision.
  handoff.handoff('sched-reconcile', body, {}, {}, { unverifiable: true, at: 10_000 })
  expect(handoff.hasUnverified(10_500)).toBe(true)
  handoff.releaseUnverifiableHold('sched-reconcile')
  expect(handoff.hasUnverified(10_500)).toBe(false)
  expect(
    handoff.update(
      { toolCallId: 'sched-reconcile', status: 'completed' },
      GENERIC_ACP_DIALECT,
      11_000,
      () => 'LATE_OK'
    )
  ).toMatchObject({ taskId: 'sched-reconcile', state: 'done', summary: 'LATE_OK' })

  // Expired unverifiable holds are pruned during writes/demoteInTurn even when hasUnverified() is
  // never called, so long-lived sessions cannot accumulate them unboundedly.
  const pruned = new AcpToolBackgroundHandoff()
  for (let i = 0; i < 200; i += 1) {
    pruned.handoff(`fail-${i}`, body, {}, {}, { unverifiable: true, at: i * (holdMs + 1) })
  }
  pruned.demoteInTurn('t', 200 * (holdMs + 1))
  expect(pruned.has('fail-0')).toBe(false)
  expect(pruned.has('fail-199')).toBe(true)
})
