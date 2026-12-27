import { describe, expect, it } from 'vitest'
import type { RpcContext } from '../../core'
import { authorOf } from './owner-message-author'

const PANE_A = 'tab_a:11111111-1111-4111-8111-111111111111'
const PANE_B = 'tab_b:22222222-2222-4222-8222-222222222222'

// An agent typed by hand into an Orca terminal: no launch token, so the host checks the pane it names.
function handTypedContext(foreground: string | null, claimedPaneKey: string): RpcContext {
  const authority = {
    ptyId: 'pty_h',
    processIncarnation: 'pty_h:inc_h',
    paneKey: PANE_A,
    hostScope: { kind: 'local', hostId: 'local' }
  }
  const runtime = {
    verifyOrchestrationCompatibilityCaller: () => null,
    getOrchestrationDispatchAuthority: () => authority,
    identifyLiveTerminalAgent: () => Promise.resolve(foreground),
    getAgentStatusRowsForPane: () => [{ paneKey: PANE_A, agentType: 'claude' }],
    getTerminalWorktreeIdForPaneKey: () => 'wt_1'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields authorOf reads.
  return {
    orchestrationCaller: undefined,
    orchestrationCompatibilityEvidence: { terminalHandle: 'term_hand', paneKey: claimedPaneKey },
    runtime
  } as unknown as RpcContext
}

describe('an agent started by hand in an Orca terminal', () => {
  it.each([
    ['a plain shell runs orca in its own pane', null, PANE_A, false],
    ['claude is in front of its own pane', 'claude', PANE_A, true],
    ['claude is in front, but the caller names another pane', 'claude', PANE_B, false]
  ] as const)('%s', async (_, foreground, claimedPaneKey, accepted) => {
    const writing = authorOf(handTypedContext(foreground, claimedPaneKey))
    await (accepted
      ? expect(writing).resolves.toEqual({
          worktreeId: 'wt_1',
          paneKey: PANE_A,
          orcaSessionId: null
        })
      : expect(writing).rejects.toThrow('Only an agent running in an Orca terminal'))
  })
})
