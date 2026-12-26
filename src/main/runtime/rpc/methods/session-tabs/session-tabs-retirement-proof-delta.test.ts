import { expect, it } from 'vitest'
import { SESSION_TABS_RETIREMENT_PROOF_DELTA_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { createSessionTabsRetirementProofDelta } from './session-tabs-retirement-proof-delta'

const PROOFS = [{ parentTabId: 'tab', leafId: 'leaf', ptyId: 'pty', terminal: 'term' }]
const CLOSED = [{ parentTabId: 'tab', reason: 'user' as const }]

it('sends each list once per worktree, and only [] says nothing is new', () => {
  const delta = createSessionTabsRetirementProofDelta([
    SESSION_TABS_RETIREMENT_PROOF_DELTA_RUNTIME_CAPABILITY
  ])
  const closedOnly = { worktree: 'wt', closedTerminalSurfaces: CLOSED }
  expect(delta(closedOnly)).toEqual({ worktree: 'wt', closedTerminalSurfaces: CLOSED })
  expect(delta({ ...closedOnly, retiredTerminalSurfaces: PROOFS })).toEqual({
    worktree: 'wt',
    retiredTerminalSurfaces: PROOFS,
    closedTerminalSurfaces: []
  })
  // An omitted list clears the client's copy, so the next one goes out whole.
  expect(delta({ worktree: 'wt' })).toEqual({ worktree: 'wt' })
  expect(delta(closedOnly)).toEqual({ worktree: 'wt', closedTerminalSurfaces: CLOSED })
})
