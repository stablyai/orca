import { expect, it } from 'vitest'
import { retainedProviderSessionRow } from './retained-provider-session-row'
import { toMutationIdentity } from './status-row-comparison'
import type { EnrichedAgentHookEventPayload } from './status-row-types'

const live: EnrichedAgentHookEventPayload = {
  paneKey: 'tab-1:leaf-1',
  worktreeId: 'repo::/wt',
  terminalHandle: 'term-1',
  connectionId: null,
  receivedAt: 1000,
  stateStartedAt: 1000,
  providerSession: { key: 'session_id', id: 'session-1' },
  payload: { agentType: 'claude', state: 'working', prompt: 'fix bug' }
}

// Why: a dismissed row keeps the pane, workspace and session of the live one. Listeners that skip
// resume-only rows, such as the plugin workspace context, tell the two apart only by this flag.
it('marks the identity of a row that only keeps a dismissed agent resume identity', () => {
  expect(toMutationIdentity(retainedProviderSessionRow(live))).toEqual({
    paneKey: 'tab-1:leaf-1',
    worktreeId: 'repo::/wt',
    terminalHandle: 'term-1',
    agentType: 'claude',
    providerSession: { key: 'session_id', id: 'session-1' },
    providerSessionOnly: true
  })
  expect(toMutationIdentity(live)).not.toHaveProperty('providerSessionOnly')
})
