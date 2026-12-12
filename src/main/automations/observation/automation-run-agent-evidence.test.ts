import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import {
  judgeHeldRunTurn,
  runAgentTurn,
  type AutomationRunAgentEvidence
} from './automation-run-agent-evidence'

const SENT_AT = 1_000_000
const HELD_MS = 30_000

function makeRun(): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observation reads only these fields.
  return {
    id: 'run-1',
    automationId: 'auto-1',
    terminalPaneKey: 'pane-1',
    dispatchedAt: SENT_AT
  } as AutomationRun
}

function makeEvidence(
  rows: ReturnType<AutomationRunAgentEvidence['getAgentStatusRowsForPane']>,
  acceptedByTurnKey: Record<number, string> = {}
): AutomationRunAgentEvidence {
  return {
    getAgentStatusRowsForPane: () => rows,
    getAcceptedReply: (_paneKey, leadTurnKey) => acceptedByTurnKey[leadTurnKey],
    subscribeStatusChanges: () => () => {},
    agentCommandsForRun: () => ['claude']
  }
}

describe('automation run observation for monitoring turns', () => {
  it('measures held duration from mainAgent.stateStartedAt rather than row.stateStartedAt', () => {
    const run = makeRun()
    const evidence = makeEvidence([
      {
        state: 'working',
        workingMode: 'monitoring',
        // Combined working state started long ago, but mainAgent only finished 5s ago.
        stateStartedAt: SENT_AT - 60_000,
        mainAgent: { state: 'done', stateStartedAt: SENT_AT + 1_000 }
      }
    ])

    expect(judgeHeldRunTurn(evidence, run, SENT_AT, SENT_AT + 6_000, HELD_MS)).toBeNull()
    expect(judgeHeldRunTurn(evidence, run, SENT_AT, SENT_AT + 1_000 + HELD_MS, HELD_MS)).toEqual({
      kind: 'completed'
    })
  })

  it('fails as interrupted when a monitoring turn ended in cancellation', () => {
    const run = makeRun()
    const evidence = makeEvidence(
      [
        {
          state: 'working',
          workingMode: 'monitoring',
          stateStartedAt: SENT_AT - 5_000,
          mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: SENT_AT + 1_000 }
        }
      ],
      { [SENT_AT + 1_000]: 'partial answer' }
    )

    expect(judgeHeldRunTurn(evidence, run, SENT_AT, SENT_AT + 1_000 + HELD_MS, HELD_MS)).toEqual({
      kind: 'failed',
      error: 'The agent was interrupted before it finished this run.',
      errorCode: 'agentInterrupted'
    })
    expect(runAgentTurn(evidence, run, SENT_AT)).toEqual({
      interrupted: true,
      reply: { text: 'partial answer', truncated: false }
    })
  })
})
