import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionTurnCompletionEvent } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import { StructuredAgentSessionTurnCompletionFeed } from './structured-agent-session-turn-completion-feed'

afterEach(() => {
  vi.useRealTimers()
})

function asking(pendingPromptIds: string[]): StructuredAgentSessionStatusState {
  const state = {
    latestRequest: { kind: 'turn', id: 'turn', turnState: 'running', outcome: null },
    owesWork: false,
    pendingPromptIds,
    summary: { status: pendingPromptIds.length > 0 ? 'attention' : 'working' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields the feed reads.
  return state as unknown as StructuredAgentSessionStatusState
}

it('raises a prompt still pending after the hold, never one a PermissionRequest hook allowed first', () => {
  vi.useFakeTimers()
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the feed reads only params here.
    sessions: new Map([['chat', { params: { location: { kind: 'local' } } }]]) as never,
    now: () => 10,
    readStatusState: async () => null,
    readChildWork: () => []
  })
  const raised: { promptId: string; sequence?: number }[] = []
  feed.subscribe({
    id: 'desktop',
    includePrompts: true,
    emit: (event: AgentSessionTurnCompletionEvent) => {
      if (event.type === 'prompt') {
        raised.push({
          promptId: event.prompt.promptId,
          sequence: event.prompt.journalCursor?.sequence
        })
      }
    }
  })
  let sequence = 0
  const observe = (pendingPromptIds: string[]) =>
    feed.observeProjection('chat', {
      epoch: 'e',
      sequence: (sequence += 1),
      state: asking(pendingPromptIds)
    })

  observe([])
  // Claude asks Orca about Bash, then withdraws the request once the user's own hook allowed it.
  observe(['bash'])
  observe([])
  // A plan review waits on the person.
  observe(['plan'])
  vi.runOnlyPendingTimers()

  expect(raised).toEqual([{ promptId: 'plan', sequence: 4 }])
})
