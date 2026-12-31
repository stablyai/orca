// @vitest-environment happy-dom
// Guards #97923: once a refusal is passed, unrelated row changes must not refilter the transcript or redraw user rows.
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { useNativeChatRefusedModels } from './use-native-chat-refused-models'

const TARGET = { kind: 'local' } as const

function row(itemId: string, body: AgentJournalRenderItem['body']): AgentJournalRenderItem {
  return { itemId, body, revision: 1, sequence: 1, observedAt: 1 }
}

const refusal = (itemId: string) =>
  row(itemId, {
    kind: 'status',
    ...agentSessionFailureWords(
      agentSessionFailureFact('modelUnavailable', {
        cliTooOld: { model: 'Opus 5.5', agent: 'claude', minVersion: '2.1.280' }
      }),
      { surface: 'row' }
    )
  })

const person = (itemId: string) =>
  row(itemId, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Go on' }] })

it.each([300, 3_000])('keeps one answer across %i unrelated row changes', (updates) => {
  const refused = [refusal('refused-1'), person('next'), refusal('refused-2')]
  const { result, rerender } = renderHook(
    ({ journalItems }) =>
      useNativeChatRefusedModels({
        target: TARGET,
        sessionId: 'chat',
        journalItems,
        submissions: [],
        backgroundWork: false
      }),
    { initialProps: { journalItems: refused } }
  )
  let models = result.current
  let hidden = models?.hiddenRows
  let newModels = 0
  let newHidden = 0
  expect([...(hidden ?? [])]).toEqual(['refused-1'])
  for (let i = 0; i < updates; i++) {
    rerender({
      journalItems: [...refused, row(`status-${i}`, { kind: 'status', text: 'Working' })]
    })
    newModels += result.current === models ? 0 : 1
    newHidden += result.current?.hiddenRows === hidden ? 0 : 1
    models = result.current
    hidden = models?.hiddenRows
  }
  expect({ newModels, newHidden }).toEqual({ newModels: 0, newHidden: 0 })

  rerender({ journalItems: [...refused, person('later')] })
  expect([...(result.current?.hiddenRows ?? [])]).toEqual(['refused-1', 'refused-2'])
})
