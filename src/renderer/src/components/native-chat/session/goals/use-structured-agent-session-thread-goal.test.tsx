// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { refuse } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { agentSessionRefusalFailure } from '../../../../../../shared/agent-session/failures/agent-session-write-failure'
import type { StructuredAgentSessionWrite } from '../structured/writes/use-structured-agent-session-mutate'
import { useStructuredAgentSessionThreadGoal } from './use-structured-agent-session-thread-goal'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

afterEach(cleanup)

it('resolves goalsDisabled only for the goals-off refusal', async () => {
  const outcomes: string[] = []
  for (const reason of ['goalsDisabled', 'providerRejected'] as const) {
    const refusal = refuse('agent_session_operation_invalid', { reason }, 'refused')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only sends a thread-goal write, whose outcome carries no value.
    const write = (async () => ({
      kind: 'not-done',
      notice: 'refused',
      failure: agentSessionRefusalFailure(refusal)
    })) as StructuredAgentSessionWrite
    const { result } = renderHook(() =>
      useStructuredAgentSessionThreadGoal({
        journalItems: [],
        support: { current: null },
        reported: undefined,
        write,
        capturePresentation: () => () => true,
        send: () => true,
        agent: 'codex'
      })
    )
    await act(async () => {
      outcomes.push(await result.current!.change({ kind: 'clear' }))
    })
  }
  expect(outcomes).toEqual(['goalsDisabled', 'refused'])
})
