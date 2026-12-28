// @vitest-environment happy-dom
// Perf contract (#71605): a Codex retry, compaction or wait shows whatever the turn holds, so it must not
// walk the turn to ask whether it is thinking. It once read every loaded item on each saved change.
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { AgentSessionTurnActivity } from '#shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionState
} from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { useStructuredAgentSessionTransportState } from './use-structured-agent-session-transport-state'

afterEach(cleanup)

function bodyReads(calls: number, activity: AgentSessionTurnActivity | null): number {
  let reads = 0
  const item = (itemId: string, sequence: number, body: AgentJournalRenderItem['body']) => ({
    itemId,
    sequence,
    observedAt: sequence,
    revision: 1,
    get body() {
      reads += 1
      return body
    }
  })
  const items: AgentJournalRenderItem[] = [
    item('turn', 1, { kind: 'turn', turnId: 't', state: 'running', startedAt: 1 }),
    ...Array.from({ length: calls }, (_, index) =>
      item(`call-${index}`, index + 2, {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'ls' },
        state: 'completed'
      })
    )
  ]
  const state: StructuredAgentSessionState = {
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch: 'e',
    items,
    activity
  }
  renderHook(() => useStructuredAgentSessionTransportState(state, true, 'codex'))
  return reads
}

it.each([300, 3_000])('reads no item of a %i-call turn for a retry', (calls) => {
  const retry = {
    turnId: 't',
    text: 'Reconnecting',
    retry: {
      kind: 'connection_error' as const,
      attempt: 1,
      retryAt: 60_000,
      rawMessage: 'Reconnecting... 1/5'
    }
  }
  expect(bodyReads(calls, retry) - bodyReads(calls, null)).toBe(0)
})
